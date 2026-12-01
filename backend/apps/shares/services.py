import logging
import secrets
from datetime import timedelta
from urllib.parse import quote

from django.conf import settings
from django.utils import timezone

from apps.appointments.emails import _send
from apps.audit.services import _client_ip
from apps.partners.permissions import get_partner_for

from .models import CODE_MINUTES, ShareEvent

logger = logging.getLogger(__name__)

FILE_LINK_MINUTES = 10


# ---------------------------------------------------------------------------
# Who may do what
# ---------------------------------------------------------------------------

def can_see_report_shares(user, report):
    """Staff see every share. A partner clinic sees all shares of reports
    for appointments it referred (including ones staff made)."""
    if user.is_staff:
        return True
    partner = get_partner_for(user)
    return partner is not None and report.appointment.referring_partner_id == partner.id


def can_manage_share(user, share):
    """Staff can edit/revoke any share; a partner only its own clinic's."""
    if user.is_staff:
        return True
    partner = get_partner_for(user)
    return partner is not None and share.created_by_partner_id == partner.id


def sharer_label(share):
    return share.created_by_partner.name if share.created_by_partner_id else "OrthoRad"


# ---------------------------------------------------------------------------
# Events
# ---------------------------------------------------------------------------

def record_event(share, kind, request=None, report_file=None, actor_email="", details=None):
    return ShareEvent.objects.create(
        share=share,
        kind=kind,
        report_file=report_file,
        file_name=(report_file.original_name or report_file.file.name) if report_file else "",
        actor_email=actor_email,
        ip_address=_client_ip(request) if request is not None else None,
        details=details or {},
    )


# ---------------------------------------------------------------------------
# Emails
# ---------------------------------------------------------------------------

def _email_context():
    return {"logo_url": f"{settings.SITE_URL}/static/react/images/logo.png"}


def share_link(raw_token):
    return f"{settings.SITE_URL}/compartido/{raw_token}"


def send_share_email(share, raw_token):
    appointment = share.report.appointment
    return _send(
        kind="share",
        to=share.recipient_email,
        subject=f"Te compartieron resultados de {appointment.patient_name} — OrthoRad",
        template="emails/report_shared.html",
        context={
            **_email_context(),
            "login_url": share_link(raw_token),
            "button_label": "Ver archivos",
            "recipient_name": share.recipient_name,
            "shared_by": sharer_label(share),
            "patient_name": appointment.patient_name,
            "study_type": appointment.service_names,
            "message": share.message,
            "expires_at": share.expires_at,
        },
    )


def new_code():
    return f"{secrets.randbelow(1_000_000):06d}"


def send_code_email(share, code):
    return _send(
        kind="share_code",
        to=share.recipient_email,
        subject="Tu código de acceso — OrthoRad",
        template="emails/share_code.html",
        context={**_email_context(), "code": code, "minutes": CODE_MINUTES},
    )


def mask_email(email):
    local, _, domain = email.partition("@")
    shown = local[:1] if len(local) <= 3 else local[:2]
    return f"{shown}{'•' * 4}@{domain}"


# ---------------------------------------------------------------------------
# Short-lived file links for the recipient
# ---------------------------------------------------------------------------

def file_link(rf, download):
    """A URL to view (inline) or download one file, valid only a few
    minutes — the recipient asks for a fresh one on every click, which is
    also what lets us log each view/download."""
    if not rf.file:
        return None
    storage = rf.file.storage
    if storage.__class__.__name__ != "GoogleCloudStorage":
        return rf.file.url  # local dev storage
    from apps.appointments.views import _gcs_client

    name = rf.original_name or rf.file.name.rsplit("/", 1)[-1]
    kind = "attachment" if download else "inline"
    ascii_name = name.encode("ascii", "ignore").decode().replace('"', "").replace("\\", "") or "archivo"
    blob = _gcs_client().bucket(settings.GS_BUCKET_NAME).blob(rf.file.name)
    return blob.generate_signed_url(
        version="v4",
        method="GET",
        expiration=timedelta(minutes=FILE_LINK_MINUTES),
        response_disposition=f'{kind}; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(name)}',
    )


def now():
    return timezone.now()
