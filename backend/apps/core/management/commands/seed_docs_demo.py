"""Fills the STAGING schema with fictional demo data for the user guides.

    DB_SCHEMA=staging python manage.py seed_docs_demo

Creates a demo staff user, a demo partner clinic with a portal user, and a
handful of today's appointments (several with multiple services, notes and
uploaded result files), then shares some of them with outside emails and
plays the recipient's side (code, access, view, download) — all through the
real API, so share histories and Historial entries are genuine.

Re-running removes the previous demo data first. Every demo record uses the
`ejemplo.com` email domain. Refuses to run outside the staging schema, and
captures every email in memory (nothing is sent).
"""

import re
from datetime import timedelta

import requests
from django.conf import settings
from django.contrib.auth.models import User
from django.core import mail
from django.core.cache import cache
from django.core.management.base import BaseCommand, CommandError
from django.db import connection
from django.test.utils import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.appointments.models import Appointment, ReportFile, Service
from apps.audit.models import AuditLog
from apps.partners.models import Partner, PartnerUser
from apps.shares.models import ReportShare

DEMO_DOMAIN = "ejemplo.com"
STAFF_EMAIL = f"laura.mendez@orthorad-{DEMO_DOMAIN}"
PARTNER_NAME = "Clínica Dental Sonrisa"
PARTNER_USER_EMAIL = f"recepcion@sonrisa-{DEMO_DOMAIN}"

# (name, email, phone, dob, time today (HH:MM), services, status, room, notes, files, partner?)
APPOINTMENTS = [
    ("María López", "maria.lopez", "5512-3401", "1988-04-12", "08:00",
     ["Radiografía Panorámica", "Lateral de Cráneo / Cefalométrica", "Trazado Cefalométrico"],
     "completed", "1", "Tratamiento de ortodoncia. Enviar copia al Dr. Ruiz.",
     ["panoramica-maria-lopez.jpg", "cefalometrica-maria-lopez.pdf", "trazado-cefalometrico.pdf"], True),
    ("José Ramírez", "jose.ramirez", "5544-8712", "1975-09-30", "09:00",
     ["CBCT para Implantes"], "completed", "2", "Evaluar zona 36 para implante.",
     ["cbct-implantes-jose-ramirez.dcm"], True),
    ("Ana Pérez", "ana.perez", "5530-2290", "2009-01-18", "10:30",
     ["Radiografía Panorámica", "Carpal"], "in_progress", "1", "Paciente menor; viene con su madre.",
     [], True),
    ("Carlos Méndez", "carlos.mendez", "5521-7765", "1992-06-05", "11:30",
     ["Periapicales", "Interproximales"], "confirmed", "2", "", [], False),
    ("Lucía Herrera", "lucia.herrera", "5598-1123", "1981-11-22", "14:00",
     ["CBCT ATM"], "pending", "1", "Dolor en ATM derecha desde hace 2 meses.", [], True),
    ("Fernando Gómez", "fernando.gomez", "5577-6630", "1969-03-08", "15:30",
     ["Radiografía Panorámica"], "pending", "1", "", [], False),
    # Earlier days, so the Pacientes page shows several day headings. A
    # "-N HH:MM" time means N days before today.
    ("Sofía Morales", "sofia.morales", "5563-4410", "1995-07-19", "-2 09:30",
     ["Radiografía Panorámica", "Radiografía ATM"], "completed", "1", "", [], True),
    ("Diego Castillo", "diego.castillo", "5508-9931", "1978-02-03", "-2 15:00",
     ["CBCT Completa (Maxilar Superior e Inferior)"], "completed", "2", "", [], False),
    ("Valeria Ruiz", "valeria.ruiz", "5517-2286", "2001-10-27", "-5 11:00",
     ["Periapicales"], "completed", "1", "", [], True),
]

CONTENT = {
    ".pdf": (b"%PDF-1.4\n% OrthoRad demo\n", "application/pdf"),
    ".jpg": (b"\xff\xd8\xff\xe0demo", "image/jpeg"),
    ".dcm": (b"DICM-demo", "application/dicom"),
}


class Command(BaseCommand):
    help = "Datos de demostración para las guías (solo en el esquema staging)."

    def handle(self, *args, **options):
        if settings.DB_SCHEMA != "staging":
            raise CommandError("Solo se ejecuta con DB_SCHEMA=staging.")
        with connection.cursor() as cur:
            cur.execute("SELECT current_schema()")
            if cur.fetchone()[0] != "staging":
                raise CommandError("La conexión no está en el esquema staging.")

        with override_settings(
            EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
            ALLOWED_HOSTS=["*"],
        ):
            mail.outbox = []
            cache.clear()
            self._cleanup()
            staff, partner, partner_user = self._people()
            appts = self._appointments(staff, partner)
            self._shares(staff, partner_user, appts)
        self.stdout.write(self.style.SUCCESS("Datos de demostración listos en staging."))

    # ------------------------------------------------------------------

    def _cleanup(self):
        demo = Appointment.all_objects.filter(patient_email__endswith=f"@{DEMO_DOMAIN}")
        files = ReportFile.all_objects.filter(report__appointment__in=demo).exclude(file="")
        if settings.GS_BUCKET_NAME:
            from apps.appointments.views import _gcs_client

            bucket = _gcs_client().bucket(settings.GS_BUCKET_NAME)
            for rf in files:
                try:
                    bucket.blob(rf.file.name).delete()
                except Exception:
                    pass
        ids = [str(i) for i in demo.values_list("id", flat=True)]
        demo.delete()
        AuditLog.objects.filter(actor_email__endswith=DEMO_DOMAIN).delete()
        AuditLog.objects.filter(object_type="appointment", object_id__in=ids).delete()
        Partner.all_objects.filter(name=PARTNER_NAME).delete()

    def _people(self):
        staff, _ = User.objects.update_or_create(
            username=STAFF_EMAIL,
            defaults={"email": STAFF_EMAIL, "first_name": "Laura", "last_name": "Méndez", "is_staff": True},
        )
        partner = Partner.objects.create(
            name=PARTNER_NAME, contact_name="Dra. Paola Ruiz",
            email=f"contacto@sonrisa-{DEMO_DOMAIN}", phone="5501-2020",
        )
        partner_user, _ = User.objects.update_or_create(
            username=PARTNER_USER_EMAIL,
            defaults={"email": PARTNER_USER_EMAIL, "first_name": "Recepción", "is_staff": False},
        )
        PartnerUser.objects.update_or_create(user=partner_user, defaults={"partner": partner})
        return staff, partner, partner_user

    def _appointments(self, staff, partner):
        client = APIClient()
        client.force_authenticate(staff)
        services = {s.name: s.id for s in Service.objects.all()}
        now = timezone.localtime()
        created = {}
        for (name, user, phone, dob, hhmm, svc, status, room, notes, files, referred) in APPOINTMENTS:
            days_ago = 0
            if hhmm.startswith("-"):
                offset, hhmm = hhmm[1:].split(" ")
                days_ago = int(offset)
            hour, minute = map(int, hhmm.split(":"))
            day = now - timedelta(days=days_ago)
            res = client.post(
                "/api/appointments/",
                {
                    "patient_name": name,
                    "patient_email": f"{user}@{DEMO_DOMAIN}",
                    "patient_phone": phone,
                    "date_of_birth": dob,
                    "services": [services[s] for s in svc],
                    "referring_partner": partner.id if referred else None,
                    "scheduled_at": day.replace(hour=hour, minute=minute, second=0, microsecond=0).isoformat(),
                    "room": room,
                    "notes": notes,
                    "status": status,
                },
                format="json",
            )
            if res.status_code != 201:
                raise CommandError(f"No se pudo crear la cita de {name}: {res.content!r}")
            appt_id = res.data["id"]
            for fname in files:
                self._upload(client, appt_id, fname)
            created[name] = Appointment.objects.get(pk=appt_id)
            self.stdout.write(f"  cita: {name} — {', '.join(svc)}")
        return created

    def _upload(self, client, appt_id, fname):
        ext = fname[fname.rfind("."):]
        body, ctype = CONTENT[ext]
        init = client.post(
            f"/api/appointments/{appt_id}/report/upload/init/",
            {"filename": fname, "content_type": ctype},
            format="json",
        ).data
        if init["mode"] == "gcs":
            requests.put(init["upload_url"], data=body, headers=init["headers"], timeout=60).raise_for_status()
            client.post(
                f"/api/appointments/{appt_id}/report/upload/{init['report_file_id']}/finalize/",
                {"notify_patient": False}, format="json",
            )
        else:
            from django.core.files.uploadedfile import SimpleUploadedFile

            client.post(
                f"/api/{init['upload_url'].lstrip('/')}",
                {"file": SimpleUploadedFile(fname, body, content_type=ctype), "notify_patient": "false"},
            )

    def _shares(self, staff, partner_user, appts):
        maria = appts["María López"]
        jose = appts["José Ramírez"]
        staff_client = APIClient()
        staff_client.force_authenticate(staff)
        partner_client = APIClient()
        partner_client.force_authenticate(partner_user)
        public = APIClient()

        def share(client, appt, email, name, message, only=None):
            files = list(appt.report.files.filter(status="stored").order_by("id"))
            if only:
                files = [f for f in files if f.original_name in only]
            res = client.post(
                "/api/shares/",
                {"report": appt.report.id, "recipient_email": email, "recipient_name": name,
                 "message": message, "file_ids": [f.id for f in files]},
                format="json",
            )
            if res.status_code != 201:
                raise CommandError(f"No se pudo compartir: {res.content!r}")
            token = re.search(r"/compartido/([A-Za-z0-9_\-]+)", mail.outbox[-1].alternatives[0][0]).group(1)
            return res.data["id"], token

        def recipient_opens(token, file_actions):
            public.post(f"/api/shared/{token}/code/")
            code = re.search(r"\b(\d{6})\b", mail.outbox[-1].body).group(1)
            session = public.post(f"/api/shared/{token}/verify/", {"code": code}).data["session"]
            files = {f["name"]: f["id"] for f in public.get(
                f"/api/shared/{token}/", HTTP_X_SHARE_SESSION=session).data["files"]}
            for fname, download in file_actions:
                public.post(
                    f"/api/shared/{token}/files/{files[fname]}/link/", {"download": download},
                    format="json", HTTP_X_SHARE_SESSION=session,
                )

        # Staff → orthodontist; opened, viewed and downloaded.
        _, token = share(
            staff_client, maria, f"dr.ruiz@{DEMO_DOMAIN}", "Dr. Andrés Ruiz",
            "Estimado doctor: le compartimos los estudios de ortodoncia de la paciente.",
            only=["panoramica-maria-lopez.jpg", "cefalometrica-maria-lopez.pdf"],
        )
        recipient_opens(token, [("panoramica-maria-lopez.jpg", False),
                                ("cefalometrica-maria-lopez.pdf", True)])

        # Partner clinic → dental lab; not opened yet.
        share(partner_client, maria, f"laboratorio@{DEMO_DOMAIN}", "Laboratorio Dental Arco",
              "Para la fabricación de los alineadores.", only=["trazado-cefalometrico.pdf"])

        # Staff typo → revoked.
        share_id, _ = share(staff_client, jose, f"dr.morales@{DEMO_DOMAIN}", "Dr. Morales", "")
        staff_client.post(f"/api/shares/{share_id}/revoke/")
        _, token = share(staff_client, jose, f"dr.morales.implantes@{DEMO_DOMAIN}", "Dr. Morales", "")
        recipient_opens(token, [("cbct-implantes-jose-ramirez.dcm", True)])

        self.stdout.write(f"  compartidos: {ReportShare.objects.filter(report__appointment__in=appts.values()).count()}")
