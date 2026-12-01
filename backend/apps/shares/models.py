"""Sharing a report's files with an outside person (no OrthoRad account).

Flow: staff or a partner clinic creates a ReportShare for a recipient email
and picks which files it shows. The recipient gets an email with a link
(valid SHARE_DAYS days). Opening it asks for a short code emailed to that
same address at that moment, so a forwarded link alone can't open patient
files. A verified code yields a ShareSession that the public page uses for
the rest of the visit. Every step is recorded as a ShareEvent (shown in the
per-report share history) and mirrored to the audit trail (Historial).

Only hashes of the link token, codes and session tokens are stored.
"""

import hashlib
import secrets
from datetime import timedelta

from django.conf import settings
from django.db import models
from django.utils import timezone

SHARE_DAYS = 14
CODE_MINUTES = 10
CODE_MAX_ATTEMPTS = 5
SESSION_HOURS = 12


def hash_token(raw):
    return hashlib.sha256(raw.encode()).hexdigest()


def new_token():
    """Returns (raw, hash). Only the hash is stored; the raw value goes in
    the email link / to the browser and is never kept server-side."""
    raw = secrets.token_urlsafe(32)
    return raw, hash_token(raw)


class ReportShare(models.Model):
    report = models.ForeignKey(
        "appointments.Report", on_delete=models.CASCADE, related_name="shares"
    )
    # The files the recipient can see. The sharer can change this at any
    # time; the link stays the same.
    files = models.ManyToManyField("appointments.ReportFile", related_name="shares", blank=True)
    recipient_email = models.EmailField()
    recipient_name = models.CharField(max_length=200, blank=True)
    message = models.TextField(blank=True)
    token_hash = models.CharField(max_length=64, unique=True)

    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    created_by_email = models.CharField(max_length=254, blank=True)
    # Set when a partner clinic shared it; null means OrthoRad staff did.
    created_by_partner = models.ForeignKey(
        "partners.Partner", null=True, blank=True, on_delete=models.SET_NULL, related_name="report_shares"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()

    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by_email = models.CharField(max_length=254, blank=True)

    first_accessed_at = models.DateTimeField(null=True, blank=True)
    last_accessed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.recipient_email} — reporte #{self.report_id}"

    @staticmethod
    def default_expiry():
        return timezone.now() + timedelta(days=SHARE_DAYS)

    @property
    def status(self):
        if self.revoked_at:
            return "revoked"
        if timezone.now() >= self.expires_at:
            return "expired"
        return "active"

    @property
    def is_active(self):
        return self.status == "active"


class ShareAccessCode(models.Model):
    share = models.ForeignKey(ReportShare, on_delete=models.CASCADE, related_name="codes")
    code_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    attempts = models.PositiveSmallIntegerField(default=0)
    used_at = models.DateTimeField(null=True, blank=True)

    @property
    def usable(self):
        return (
            self.used_at is None
            and self.attempts < CODE_MAX_ATTEMPTS
            and timezone.now() < self.expires_at
        )


class ShareSession(models.Model):
    share = models.ForeignKey(ReportShare, on_delete=models.CASCADE, related_name="sessions")
    token_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()


class ShareEvent(models.Model):
    class Kind(models.TextChoices):
        CREATED = "created", "Compartido"
        EMAIL_SENT = "email_sent", "Correo enviado"
        EMAIL_FAILED = "email_failed", "Falló el envío del correo"
        FILES_UPDATED = "files_updated", "Archivos visibles actualizados"
        CODE_SENT = "code_sent", "Código de acceso enviado"
        CODE_FAILED = "code_failed", "Código incorrecto"
        ACCESSED = "accessed", "Accedió al enlace"
        FILE_VIEWED = "file_viewed", "Vio un archivo"
        FILE_DOWNLOADED = "file_downloaded", "Descargó un archivo"
        REVOKED = "revoked", "Acceso revocado"

    share = models.ForeignKey(ReportShare, on_delete=models.CASCADE, related_name="events")
    kind = models.CharField(max_length=20, choices=Kind.choices)
    report_file = models.ForeignKey(
        "appointments.ReportFile", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    # Snapshot, so the history still reads right if the file is later removed.
    file_name = models.CharField(max_length=255, blank=True)
    actor_email = models.CharField(max_length=254, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    details = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]
