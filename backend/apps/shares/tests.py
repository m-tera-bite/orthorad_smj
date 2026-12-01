import re
from datetime import timedelta

from django.contrib.auth.models import User
from django.core import mail
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from apps.appointments.models import Appointment, Report, ReportFile, Service
from apps.audit.models import AuditLog
from apps.partners.models import Partner, PartnerUser

from .models import ReportShare, ShareEvent


def _code_from_outbox():
    return re.search(r"\b(\d{6})\b", mail.outbox[-1].body).group(1)


def _token_from_outbox():
    return re.search(r"/compartido/([A-Za-z0-9_\-]+)", mail.outbox[-1].alternatives[0][0]).group(1)


class ShareTests(APITestCase):
    def setUp(self):
        cache.clear()  # throttle counters
        service = Service.objects.create(name="Panorámica")
        self.partner_a = Partner.objects.create(name="Clínica A")
        self.partner_b = Partner.objects.create(name="Clínica B")
        self.staff = User.objects.create_user("staff@x.com", email="staff@x.com", is_staff=True)
        self.user_a = User.objects.create_user("a@a.com", email="a@a.com")
        PartnerUser.objects.create(user=self.user_a, partner=self.partner_a)
        self.user_b = User.objects.create_user("b@b.com", email="b@b.com")
        PartnerUser.objects.create(user=self.user_b, partner=self.partner_b)

        self.appt = Appointment.objects.create(
            patient_name="Ana Paciente", service=service, referring_partner=self.partner_a,
            scheduled_at=timezone.now(),
        )
        self.appt.services.set([service])
        self.report = Report.objects.create(appointment=self.appt)
        self.f1 = self._file("rx.pdf")
        self.f2 = self._file("cbct.dcm")
        self.pending = ReportFile.objects.create(
            report=self.report, original_name="subiendo.pdf", status=ReportFile.Status.PENDING
        )
        self.public = APIClient()

    def _file(self, name):
        return ReportFile.objects.create(
            report=self.report, original_name=name, file=f"reports/x/{name}",
            status=ReportFile.Status.STORED,
        )

    def _share(self, user, file_ids, email="Externo@Mail.com"):
        self.client.force_authenticate(user)
        return self.client.post(
            "/api/shares/",
            {"report": self.report.id, "recipient_email": email, "file_ids": file_ids,
             "message": "Para su revisión"},
            format="json",
        )

    def _verify(self, token):
        self.assertEqual(self.public.post(f"/api/shared/{token}/code/").status_code, 200)
        res = self.public.post(f"/api/shared/{token}/verify/", {"code": _code_from_outbox()})
        self.assertEqual(res.status_code, 200, res.content)
        return res

    # ---------------- creating ----------------

    def test_staff_share_sends_email_and_logs(self):
        res = self._share(self.staff, [self.f1.id])
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(res.data["email_sent"])
        self.assertEqual(res.data["recipient_email"], "externo@mail.com")
        self.assertEqual(res.data["shared_by"], "OrthoRad")
        self.assertEqual(res.data["shared_by_role"], "staff")
        self.assertEqual(mail.outbox[-1].to, ["externo@mail.com"])
        self.assertIn("/compartido/", mail.outbox[-1].alternatives[0][0])
        share = ReportShare.objects.get()
        self.assertAlmostEqual(
            share.expires_at, timezone.now() + timedelta(days=14), delta=timedelta(minutes=1)
        )
        kinds = list(share.events.values_list("kind", flat=True))
        self.assertEqual(kinds, ["created", "email_sent"])
        self.assertTrue(AuditLog.objects.filter(action="share", object_type="report_share").exists())

    def test_partner_can_share_referred_report_only(self):
        self.assertEqual(self._share(self.user_a, [self.f1.id]).status_code, 201)
        self.assertEqual(ReportShare.objects.get().created_by_partner, self.partner_a)
        self.client.force_authenticate(self.staff)
        row = self.client.get(f"/api/shares/?report={self.report.id}").data[0]
        self.assertEqual((row["shared_by_role"], row["shared_by"]), ("partner", "Clínica A"))
        self.assertEqual(self._share(self.user_b, [self.f1.id]).status_code, 403)

    def test_cannot_share_unfinished_or_foreign_files(self):
        self.assertEqual(self._share(self.staff, [self.pending.id]).status_code, 400)
        self.assertEqual(self._share(self.staff, [999999]).status_code, 400)
        self.assertEqual(self._share(self.staff, []).status_code, 400)

    def test_anonymous_cannot_share(self):
        res = self.public.post("/api/shares/", {"report": self.report.id}, format="json")
        self.assertIn(res.status_code, (401, 403))

    # ---------------- recipient flow ----------------

    def test_link_requires_emailed_code(self):
        self._share(self.staff, [self.f1.id])
        token = _token_from_outbox()
        res = self.public.get(f"/api/shared/{token}/")
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.data["verified"])
        self.assertNotIn("files", res.data)
        self.assertNotIn("patient_name", res.data)
        self.assertTrue(res.data["email_hint"].endswith("@mail.com"))

        self.public.post(f"/api/shared/{token}/code/")
        res = self.public.post(f"/api/shared/{token}/verify/", {"code": "000000"})
        # (an accidental match with the real code is a 1-in-a-million flake)
        self.assertEqual(res.status_code, 400)
        res = self.public.post(f"/api/shared/{token}/verify/", {"code": _code_from_outbox()})
        self.assertEqual(res.status_code, 200)
        self.assertEqual([f["name"] for f in res.data["files"]], ["rx.pdf"])
        self.assertEqual(res.data["patient_name"], "Ana Paciente")

        share = ReportShare.objects.get()
        self.assertIsNotNone(share.first_accessed_at)
        self.assertIn(ShareEvent.Kind.ACCESSED, share.events.values_list("kind", flat=True))
        entry = AuditLog.objects.filter(object_type="report_share", action="view").first()
        self.assertEqual(entry.actor_email, "externo@mail.com")

    def test_code_locks_after_too_many_attempts(self):
        self._share(self.staff, [self.f1.id])
        token = _token_from_outbox()
        self.public.post(f"/api/shared/{token}/code/")
        real = _code_from_outbox()
        wrong = "111111" if real != "111111" else "222222"
        for _ in range(5):
            self.public.post(f"/api/shared/{token}/verify/", {"code": wrong})
        res = self.public.post(f"/api/shared/{token}/verify/", {"code": real})
        self.assertEqual(res.status_code, 400)

    def test_file_links_are_logged_and_scoped(self):
        self._share(self.staff, [self.f1.id])
        token = _token_from_outbox()
        session = self._verify(token).data["session"]
        h = {"HTTP_X_SHARE_SESSION": session}

        res = self.public.post(f"/api/shared/{token}/files/{self.f1.id}/link/", {"download": True}, format="json", **h)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data["url"])
        res = self.public.post(f"/api/shared/{token}/files/{self.f1.id}/link/", {}, format="json", **h)
        self.assertEqual(res.status_code, 200)
        # Not shared → not reachable
        res = self.public.post(f"/api/shared/{token}/files/{self.f2.id}/link/", {}, format="json", **h)
        self.assertEqual(res.status_code, 404)
        # No session → refused
        res = self.public.post(f"/api/shared/{token}/files/{self.f1.id}/link/", {}, format="json")
        self.assertEqual(res.status_code, 401)

        kinds = list(ReportShare.objects.get().events.values_list("kind", flat=True))
        self.assertIn("file_downloaded", kinds)
        self.assertIn("file_viewed", kinds)
        self.assertTrue(AuditLog.objects.filter(action="download", actor_email="externo@mail.com").exists())

    # ---------------- managing ----------------

    def test_sharer_changes_visible_files_same_link(self):
        self._share(self.user_a, [self.f1.id])
        token = _token_from_outbox()
        share = ReportShare.objects.get()
        res = self.client.patch(
            f"/api/shares/{share.id}/files/", {"file_ids": [self.f2.id]}, format="json"
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual([f["name"] for f in res.data["files"]], ["cbct.dcm"])
        data = self._verify(token).data
        self.assertEqual([f["name"] for f in data["files"]], ["cbct.dcm"])
        event = share.events.get(kind="files_updated")
        self.assertEqual(event.details, {"agregados": ["cbct.dcm"], "quitados": ["rx.pdf"]})

    def test_history_visibility_and_management_rights(self):
        self._share(self.staff, [self.f1.id])
        share = ReportShare.objects.get()
        # Referring partner sees the staff share but can't manage it.
        self.client.force_authenticate(self.user_a)
        res = self.client.get(f"/api/shares/?report={self.report.id}")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 1)
        self.assertFalse(res.data[0]["can_manage"])
        self.assertEqual(self.client.post(f"/api/shares/{share.id}/revoke/").status_code, 403)
        self.assertEqual(
            self.client.patch(f"/api/shares/{share.id}/files/", {"file_ids": [self.f2.id]}, format="json").status_code,
            403,
        )
        # Another clinic sees nothing.
        self.client.force_authenticate(self.user_b)
        self.assertEqual(self.client.get(f"/api/shares/?report={self.report.id}").status_code, 403)

    def test_revoke_and_expiry_close_the_link(self):
        self._share(self.user_a, [self.f1.id])
        token = _token_from_outbox()
        share = ReportShare.objects.get()
        session = self._verify(token).data["session"]

        res = self.client.post(f"/api/shares/{share.id}/revoke/")  # still partner A
        self.assertEqual(res.data["status"], "revoked")
        self.assertEqual(self.public.get(f"/api/shared/{token}/").status_code, 410)
        res = self.public.post(
            f"/api/shared/{token}/files/{self.f1.id}/link/", {}, format="json",
            HTTP_X_SHARE_SESSION=session,
        )
        self.assertEqual(res.status_code, 410)

        self._share(self.staff, [self.f1.id], email="otro@mail.com")
        token2 = _token_from_outbox()
        ReportShare.objects.filter(recipient_email="otro@mail.com").update(
            expires_at=timezone.now() - timedelta(seconds=1)
        )
        res = self.public.get(f"/api/shared/{token2}/")
        self.assertEqual(res.status_code, 410)
        self.assertEqual(res.data["status"], "expired")

    def test_unknown_token(self):
        self.assertEqual(self.public.get("/api/shared/nope/").status_code, 404)
