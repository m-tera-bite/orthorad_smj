import hmac
from datetime import timedelta

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.appointments.models import Report, ReportFile
from apps.audit.models import AuditLog
from apps.audit.services import log_action
from apps.partners.permissions import get_partner_for

from .models import (
    CODE_MAX_ATTEMPTS,
    CODE_MINUTES,
    SESSION_HOURS,
    ReportShare,
    ShareAccessCode,
    ShareEvent,
    ShareSession,
    hash_token,
    new_token,
)
from .serializers import ReportShareSerializer, ShareCreateSerializer, ShareFilesSerializer
from .services import (
    can_manage_share,
    can_see_report_shares,
    file_link,
    mask_email,
    new_code,
    now,
    record_event,
    send_code_email,
    send_share_email,
    sharer_label,
)

OBJECT_TYPE = "report_share"


def _file_name(rf):
    return rf.original_name or rf.file.name.rsplit("/", 1)[-1]


def _shares_queryset():
    return ReportShare.objects.select_related(
        "created_by_partner", "report__appointment"
    ).prefetch_related("files", "events")


def _shareable_files(report, file_ids):
    """The requested files, if every one belongs to this report and finished
    uploading. Returns None if any id is invalid."""
    ids = set(file_ids)
    files = list(
        ReportFile.objects.filter(report=report, id__in=ids, status=ReportFile.Status.STORED)
    )
    return files if len(files) == len(ids) else None


# ---------------------------------------------------------------------------
# Staff / partner clinic endpoints
# ---------------------------------------------------------------------------

class ReportShareListCreateView(APIView):
    """GET ?report=<id> — share history of a report.
    POST — share a report's files with an outside email."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        report = get_object_or_404(
            Report.objects.select_related("appointment"), pk=request.query_params.get("report")
        )
        if not can_see_report_shares(request.user, report):
            return Response({"detail": "No autorizado."}, status=403)
        shares = _shares_queryset().filter(report=report)
        return Response(ReportShareSerializer(shares, many=True, context={"request": request}).data)

    def post(self, request):
        data = ShareCreateSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        v = data.validated_data
        report = get_object_or_404(
            Report.objects.select_related("appointment", "appointment__referring_partner"),
            pk=v["report"],
            appointment__deleted_at__isnull=True,
        )
        if not can_see_report_shares(request.user, report):
            return Response({"detail": "No autorizado."}, status=403)
        files = _shareable_files(report, v["file_ids"])
        if files is None:
            return Response(
                {"file_ids": "Selecciona archivos ya cargados de este reporte."}, status=400
            )

        raw_token, token_hash = new_token()
        partner = None if request.user.is_staff else get_partner_for(request.user)
        with transaction.atomic():
            share = ReportShare.objects.create(
                report=report,
                recipient_email=v["recipient_email"].strip().lower(),
                recipient_name=v.get("recipient_name", "").strip(),
                message=v.get("message", "").strip(),
                token_hash=token_hash,
                created_by=request.user,
                created_by_email=request.user.email or request.user.username,
                created_by_partner=partner,
                expires_at=ReportShare.default_expiry(),
            )
            share.files.set(files)
            record_event(
                share, ShareEvent.Kind.CREATED, request,
                actor_email=share.created_by_email,
                details={"archivos": [_file_name(f) for f in files]},
            )

        attempt = send_share_email(share, raw_token)
        record_event(
            share,
            ShareEvent.Kind.EMAIL_SENT if attempt["success"] else ShareEvent.Kind.EMAIL_FAILED,
            request,
            details={"error": attempt["error"]} if attempt["error"] else {},
        )
        appointment = report.appointment
        log_action(
            request,
            AuditLog.Action.SHARE,
            object_type=OBJECT_TYPE,
            object_id=share.id,
            description=(
                f"Compartió el reporte de {appointment.patient_name} (cita #{appointment.id})"
                f" con {share.recipient_email} — {len(files)} archivo(s)"
            ),
            details={
                "destinatario": share.recipient_email,
                "cita": appointment.id,
                "archivos": [_file_name(f) for f in files],
                "vence": share.expires_at.isoformat(),
                "correo_enviado": attempt["success"],
                "error_correo": attempt["error"],
            },
        )
        share = _shares_queryset().get(pk=share.pk)
        body = ReportShareSerializer(share, context={"request": request}).data
        body["email_sent"] = attempt["success"]
        return Response(body, status=201)


class ReportShareFilesView(APIView):
    """PATCH — change which files the recipient can see (same link)."""

    permission_classes = [permissions.IsAuthenticated]

    def patch(self, request, pk):
        share = get_object_or_404(_shares_queryset(), pk=pk)
        if not can_see_report_shares(request.user, share.report) or not can_manage_share(
            request.user, share
        ):
            return Response({"detail": "No autorizado."}, status=403)
        if not share.is_active:
            return Response({"detail": "Este enlace ya no está activo."}, status=400)
        data = ShareFilesSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        files = _shareable_files(share.report, data.validated_data["file_ids"])
        if files is None:
            return Response(
                {"file_ids": "Selecciona archivos ya cargados de este reporte."}, status=400
            )

        before = {f.id: _file_name(f) for f in share.files.all()}
        after = {f.id: _file_name(f) for f in files}
        added = [after[i] for i in after.keys() - before.keys()]
        removed = [before[i] for i in before.keys() - after.keys()]
        if added or removed:
            share.files.set(files)
            actor = request.user.email or request.user.username
            record_event(
                share, ShareEvent.Kind.FILES_UPDATED, request,
                actor_email=actor, details={"agregados": added, "quitados": removed},
            )
            log_action(
                request,
                AuditLog.Action.SHARE,
                object_type=OBJECT_TYPE,
                object_id=share.id,
                description=(
                    f"Cambió los archivos visibles para {share.recipient_email}"
                    f" (reporte de {share.report.appointment.patient_name})"
                ),
                details={"agregados": added, "quitados": removed},
            )
        share = _shares_queryset().get(pk=share.pk)
        return Response(ReportShareSerializer(share, context={"request": request}).data)


class ReportShareRevokeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        share = get_object_or_404(_shares_queryset(), pk=pk)
        if not can_see_report_shares(request.user, share.report) or not can_manage_share(
            request.user, share
        ):
            return Response({"detail": "No autorizado."}, status=403)
        if share.revoked_at is None:
            actor = request.user.email or request.user.username
            share.revoked_at = now()
            share.revoked_by_email = actor
            share.save(update_fields=["revoked_at", "revoked_by_email"])
            share.sessions.all().delete()
            record_event(share, ShareEvent.Kind.REVOKED, request, actor_email=actor)
            log_action(
                request,
                AuditLog.Action.SHARE,
                object_type=OBJECT_TYPE,
                object_id=share.id,
                description=(
                    f"Revocó el acceso de {share.recipient_email}"
                    f" al reporte de {share.report.appointment.patient_name}"
                ),
                details={"destinatario": share.recipient_email},
            )
        share = _shares_queryset().get(pk=share.pk)
        return Response(ReportShareSerializer(share, context={"request": request}).data)


# ---------------------------------------------------------------------------
# Public endpoints for the outside recipient (no account)
# ---------------------------------------------------------------------------

INACTIVE_MESSAGES = {
    "expired": "Este enlace venció. Pide a quien te lo compartió que lo envíe de nuevo.",
    "revoked": "Este enlace fue desactivado por quien lo compartió.",
}


class _PublicShareView(APIView):
    # No auth at all: a stale staff token in the browser must not make these
    # fail, and nothing here depends on who is logged in.
    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def load_share(self, token):
        share = (
            ReportShare.objects.select_related("report__appointment", "created_by_partner")
            .filter(token_hash=hash_token(token), report__appointment__deleted_at__isnull=True)
            .first()
        )
        if share is None:
            return None, Response({"detail": "Enlace no válido."}, status=404)
        if not share.is_active:
            return None, Response(
                {"detail": INACTIVE_MESSAGES[share.status], "status": share.status}, status=410
            )
        return share, None

    def load_session(self, request, share):
        raw = request.headers.get("X-Share-Session", "")
        if not raw:
            return None
        return ShareSession.objects.filter(
            share=share, token_hash=hash_token(raw), expires_at__gt=now()
        ).first()

    def content(self, share):
        appointment = share.report.appointment
        files = share.files.filter(status=ReportFile.Status.STORED, deleted_at__isnull=True)
        return {
            "patient_name": appointment.patient_name,
            "services": [s.name for s in appointment.service_list],
            "scheduled_at": appointment.scheduled_at,
            "shared_by": sharer_label(share),
            "recipient_name": share.recipient_name,
            "message": share.message,
            "expires_at": share.expires_at,
            "files": [{"id": f.id, "name": _file_name(f)} for f in files],
        }

    def audit(self, request, share, action, description, details=None):
        log_action(
            request,
            action,
            object_type=OBJECT_TYPE,
            object_id=share.id,
            description=description,
            details={"destinatario": share.recipient_email, **(details or {})},
            actor_email=share.recipient_email,
        )


class PublicShareView(_PublicShareView):
    """GET — link status; with a valid X-Share-Session, also the files."""

    def get(self, request, token):
        share, error = self.load_share(token)
        if error:
            return error
        body = {
            "status": share.status,
            "email_hint": mask_email(share.recipient_email),
            "shared_by": sharer_label(share),
            "expires_at": share.expires_at,
            "verified": False,
        }
        if self.load_session(request, share):
            body.update(verified=True, **self.content(share))
        return Response(body)


class PublicShareCodeView(_PublicShareView):
    """POST — email a fresh verification code to the recipient."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "share_code"

    def post(self, request, token):
        share, error = self.load_share(token)
        if error:
            return error
        recent = share.codes.filter(created_at__gt=now() - timedelta(seconds=60)).exists()
        if recent:
            return Response(
                {"detail": "Ya enviamos un código hace un momento. Revisa tu correo o espera un minuto."},
                status=429,
            )
        code = new_code()
        ShareAccessCode.objects.create(
            share=share, code_hash=hash_token(code), expires_at=now() + timedelta(minutes=CODE_MINUTES)
        )
        attempt = send_code_email(share, code)
        if not attempt["success"]:
            return Response({"detail": "No se pudo enviar el código. Intenta de nuevo."}, status=502)
        record_event(share, ShareEvent.Kind.CODE_SENT, request, actor_email=share.recipient_email)
        return Response({"email_hint": mask_email(share.recipient_email), "minutes": CODE_MINUTES})


class PublicShareVerifyView(_PublicShareView):
    """POST {code} — on success returns a session token plus the files."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "share_verify"

    def post(self, request, token):
        share, error = self.load_share(token)
        if error:
            return error
        code = str(request.data.get("code", "")).strip()
        access = share.codes.order_by("-created_at").first()
        if access is None or not access.usable:
            return Response(
                {"detail": "El código venció o ya no es válido. Solicita uno nuevo."}, status=400
            )
        if not hmac.compare_digest(access.code_hash, hash_token(code)):
            access.attempts += 1
            access.save(update_fields=["attempts"])
            record_event(share, ShareEvent.Kind.CODE_FAILED, request, actor_email=share.recipient_email)
            left = CODE_MAX_ATTEMPTS - access.attempts
            msg = (
                f"Código incorrecto. Te quedan {left} intento(s)."
                if left > 0
                else "Código incorrecto. Solicita un código nuevo."
            )
            return Response({"detail": msg}, status=400)

        access.used_at = now()
        access.save(update_fields=["used_at"])
        raw_session, session_hash = new_token()
        ShareSession.objects.create(
            share=share,
            token_hash=session_hash,
            expires_at=min(share.expires_at, now() + timedelta(hours=SESSION_HOURS)),
        )
        first_time = share.first_accessed_at is None
        share.last_accessed_at = now()
        if first_time:
            share.first_accessed_at = share.last_accessed_at
        share.save(update_fields=["first_accessed_at", "last_accessed_at"])
        record_event(share, ShareEvent.Kind.ACCESSED, request, actor_email=share.recipient_email)
        self.audit(
            request, share, AuditLog.Action.VIEW,
            f"{share.recipient_email} accedió a los archivos compartidos de"
            f" {share.report.appointment.patient_name}"
            + (" (primer acceso)" if first_time else ""),
        )
        return Response({"session": raw_session, "status": share.status, **self.content(share)})


class PublicShareFileLinkView(_PublicShareView):
    """POST {download: bool} — a short-lived URL for one shared file; each
    call is logged as a view or a download."""

    def post(self, request, token, file_id):
        share, error = self.load_share(token)
        if error:
            return error
        if not self.load_session(request, share):
            return Response({"detail": "Tu sesión venció. Verifica tu correo de nuevo."}, status=401)
        rf = share.files.filter(
            pk=file_id, status=ReportFile.Status.STORED, deleted_at__isnull=True
        ).first()
        if rf is None:
            return Response({"detail": "Este archivo ya no está disponible."}, status=404)
        download = bool(request.data.get("download"))
        url = file_link(rf, download=download)
        if not url:
            return Response({"detail": "Este archivo ya no está disponible."}, status=404)
        record_event(
            share,
            ShareEvent.Kind.FILE_DOWNLOADED if download else ShareEvent.Kind.FILE_VIEWED,
            request, report_file=rf, actor_email=share.recipient_email,
        )
        self.audit(
            request, share,
            AuditLog.Action.DOWNLOAD if download else AuditLog.Action.VIEW,
            f"{share.recipient_email} {'descargó' if download else 'abrió'} «{_file_name(rf)}»"
            f" (compartido, {share.report.appointment.patient_name})",
            {"archivo": _file_name(rf)},
        )
        return Response({"url": url})
