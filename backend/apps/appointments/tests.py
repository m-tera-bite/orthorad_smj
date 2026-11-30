from datetime import timedelta

from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.audit.models import AuditLog

from .models import Appointment, Service


class MultiServiceAppointmentTests(APITestCase):
    def setUp(self):
        self.pano = Service.objects.create(name="Panorámica")
        self.cbct = Service.objects.create(name="CBCT")
        self.ceph = Service.objects.create(name="Cefalometría")
        self.staff = User.objects.create_user(
            username="staff@x.com", email="staff@x.com", is_staff=True
        )

    def _payload(self, **extra):
        data = {
            "patient_name": "Ana",
            "patient_email": "ana@example.com",
            "patient_phone": "1234",
            "scheduled_at": (timezone.now() + timedelta(days=2)).isoformat(),
        }
        data.update(extra)
        return data

    def test_public_booking_with_several_services(self):
        res = self.client.post(
            "/api/appointments/",
            self._payload(services=[self.cbct.id, self.pano.id]),
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        appt = Appointment.objects.get(pk=res.data["id"])
        self.assertEqual(set(appt.services.values_list("id", flat=True)), {self.pano.id, self.cbct.id})
        # Legacy column holds the first picked service.
        self.assertEqual(appt.service_id, self.cbct.id)
        self.assertEqual(res.data["service_name"], "Panorámica, CBCT")
        self.assertEqual(res.data["services"], [self.pano.id, self.cbct.id])

    def test_legacy_single_service_payload_still_works(self):
        res = self.client.post(
            "/api/appointments/", self._payload(service=self.pano.id), format="json"
        )
        self.assertEqual(res.status_code, 201, res.content)
        appt = Appointment.objects.get(pk=res.data["id"])
        self.assertEqual(list(appt.services.all()), [self.pano])

    def test_duplicates_are_collapsed(self):
        res = self.client.post(
            "/api/appointments/",
            self._payload(services=[self.pano.id, self.pano.id]),
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.data["services"], [self.pano.id])

    def test_at_least_one_service_required(self):
        for payload in (self._payload(), self._payload(services=[])):
            res = self.client.post("/api/appointments/", payload, format="json")
            self.assertEqual(res.status_code, 400)
            self.assertIn("services", res.data)

    def test_staff_edit_replaces_services_and_is_audited(self):
        appt = Appointment.objects.create(
            patient_name="Ana", service=self.pano,
            scheduled_at=timezone.now() + timedelta(days=1),
        )
        appt.services.set([self.pano])
        self.client.force_authenticate(self.staff)
        res = self.client.patch(
            f"/api/appointments/{appt.id}/",
            {"services": [self.cbct.id, self.ceph.id]},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["service_name"], "CBCT, Cefalometría")
        appt.refresh_from_db()
        self.assertEqual(appt.service_id, self.cbct.id)
        entry = AuditLog.objects.filter(action=AuditLog.Action.UPDATE).first()
        self.assertEqual(
            entry.details["cambios"]["servicios"],
            {"antes": "Panorámica", "despues": "CBCT, Cefalometría"},
        )

    def test_partial_edit_without_services_keeps_them(self):
        appt = Appointment.objects.create(
            patient_name="Ana", service=self.pano,
            scheduled_at=timezone.now() + timedelta(days=1),
        )
        appt.services.set([self.pano, self.cbct])
        self.client.force_authenticate(self.staff)
        res = self.client.patch(
            f"/api/appointments/{appt.id}/", {"room": "Sala 2"}, format="json"
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["service_name"], "Panorámica, CBCT")

    def test_rows_with_only_legacy_service_still_display(self):
        appt = Appointment.objects.create(
            patient_name="Ana", service=self.ceph,
            scheduled_at=timezone.now() + timedelta(days=1),
        )
        self.assertEqual(appt.service_names, "Cefalometría")
