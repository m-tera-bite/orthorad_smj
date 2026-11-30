"""Builds / refreshes the `staging` schema as an anonymized copy of production.

    DB_SCHEMA=staging python manage.py setup_staging

1. Creates the `staging` schema (if missing) in the same Postgres database.
2. Runs migrations inside it, so it has exactly the tables the current code
   expects (it may legitimately be *ahead* of `public` while testing a new
   migration).
3. Empties every staging table and copies production (`public`) rows into
   it, column by column for the columns both sides share.
4. Anonymizes patient data and partner contact details, drops sessions and
   the audit trail (its JSON snapshots are full of patient data).

It only ever *reads* from `public`; every write goes to `staging`, and it
refuses to run unless the connection is pinned to the staging schema.
Re-running it wipes whatever was tested in staging and starts fresh.
"""

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction

SOURCE = "public"
TARGET = "staging"

# Kept as staging's own: its migration history must reflect staging's tables.
KEEP_TABLES = {"django_migrations"}
# Emptied but not copied: sessions are live logins, the audit trail stores
# patient snapshots, the admin log stores object names — the anonymization
# below can't reach inside either.
SKIP_TABLES = {"django_session", "audit_auditlog", "django_admin_log"}

ANONYMIZE_SQL = [
    # Patients are grouped by email across the app, so derive the fake
    # identity from the original email (or name when there is no email) —
    # every appointment of one person maps to the same fake patient.
    """
    UPDATE appointments_appointment SET
        patient_name = 'Paciente ' || upper(left(md5(lower(coalesce(nullif(patient_email, ''), patient_name))), 6)),
        patient_email = CASE WHEN patient_email = '' THEN ''
            ELSE 'p_' || left(md5(lower(patient_email)), 10) || '@example.test' END,
        patient_phone = CASE WHEN patient_phone = '' THEN ''
            ELSE '5555' || lpad((abs(hashtext(patient_phone)) % 10000)::text, 4, '0') END,
        date_of_birth = CASE WHEN date_of_birth IS NULL THEN NULL
            ELSE date '1960-01-01' + (abs(hashtext(lower(coalesce(nullif(patient_email, ''), patient_name)))) % 18000) END,
        notes = ''
    """,
    """
    UPDATE partners_partner SET
        contact_name = CASE WHEN contact_name = '' THEN '' ELSE 'Contacto ' || id END,
        email = CASE WHEN email = '' THEN '' ELSE 'clinica' || id || '@example.test' END,
        phone = CASE WHEN phone = '' THEN '' ELSE '5555' || lpad(id::text, 4, '0') END
    """,
    """
    UPDATE partners_notification SET
        message = 'Resultados de la cita #' || appointment_id || ' disponibles'
    """,
    # Patient-portal accounts are patients too. Staff and partner-clinic
    # users are kept as-is so they can still log in to staging.
    """
    UPDATE auth_user u SET
        first_name = 'Paciente', last_name = u.id::text,
        email = 'u' || u.id || '@example.test', username = 'paciente_' || u.id
    FROM portal_patientprofile p WHERE p.user_id = u.id
    """,
    """
    UPDATE portal_patientprofile SET
        phone = CASE WHEN phone = '' THEN '' ELSE '5555' || lpad(id::text, 4, '0') END,
        date_of_birth = CASE WHEN date_of_birth IS NULL THEN NULL
            ELSE date '1960-01-01' + (id * 97 % 18000)::int END
    """,
]


class Command(BaseCommand):
    help = "Crea/refresca el esquema `staging` como copia anonimizada de producción."

    def add_arguments(self, parser):
        parser.add_argument(
            "--no-copy",
            action="store_true",
            help="Solo crea el esquema y aplica migraciones, sin copiar datos.",
        )

    def handle(self, *args, no_copy=False, **options):
        if settings.DB_SCHEMA != TARGET:
            raise CommandError(
                f"Ejecuta con DB_SCHEMA={TARGET} (actual: {settings.DB_SCHEMA or 'vacío'})."
            )

        with connection.cursor() as cur:
            cur.execute(f"CREATE SCHEMA IF NOT EXISTS {TARGET}")
            cur.execute("SELECT current_schema()")
            current = cur.fetchone()[0]
        if current != TARGET:
            raise CommandError(
                f"La conexión usa el esquema {current!r}, no {TARGET!r}. ¿Estás usando el "
                "pooler de transacciones (puerto 6543)? Usa el session pooler (5432)."
            )
        self.stdout.write(f"Esquema '{TARGET}' listo. Aplicando migraciones…")
        call_command("migrate", interactive=False, verbosity=1)

        if no_copy:
            self.stdout.write(self.style.SUCCESS("Listo (sin copiar datos)."))
            return

        with transaction.atomic(), connection.cursor() as cur:
            # Django creates FKs as DEFERRABLE INITIALLY DEFERRED, so inside
            # one transaction tables can be filled in any order.
            cur.execute("SET CONSTRAINTS ALL DEFERRED")
            tables = self._tables(cur, TARGET)
            source_tables = set(self._tables(cur, SOURCE))
            to_clear = [t for t in tables if t not in KEEP_TABLES]
            if to_clear:
                cur.execute(
                    "TRUNCATE " + ", ".join(f'{TARGET}."{t}"' for t in to_clear) + " CASCADE"
                )

            for table in to_clear:
                if table in SKIP_TABLES or table not in source_tables:
                    continue
                cols = self._shared_columns(cur, table)
                col_sql = ", ".join(f'"{c}"' for c in cols)
                cur.execute(
                    f'INSERT INTO {TARGET}."{table}" ({col_sql}) '
                    f'SELECT {col_sql} FROM {SOURCE}."{table}"'
                )
                self.stdout.write(f"  {table}: {cur.rowcount} filas")

            for sql in ANONYMIZE_SQL:
                cur.execute(sql)
            self._reset_sequences(cur, to_clear)

        self.stdout.write(self.style.SUCCESS(
            "Staging copiado y anonimizado. Producción (public) no fue modificada."
        ))

    @staticmethod
    def _tables(cur, schema):
        cur.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = %s AND table_type = 'BASE TABLE' ORDER BY table_name",
            [schema],
        )
        return [r[0] for r in cur.fetchall()]

    @staticmethod
    def _shared_columns(cur, table):
        cur.execute(
            """
            SELECT t.column_name FROM information_schema.columns t
            JOIN information_schema.columns s
              ON s.table_schema = %s AND s.table_name = t.table_name
             AND s.column_name = t.column_name
            WHERE t.table_schema = %s AND t.table_name = %s
            ORDER BY t.ordinal_position
            """,
            [SOURCE, TARGET, table],
        )
        return [r[0] for r in cur.fetchall()]

    @staticmethod
    def _reset_sequences(cur, tables):
        for table in tables:
            cur.execute(
                "SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = %s AND table_name = %s AND column_name = 'id'",
                [TARGET, table],
            )
            if not cur.fetchone():
                continue
            cur.execute(
                "SELECT pg_get_serial_sequence(%s, 'id')", [f'{TARGET}."{table}"']
            )
            row = cur.fetchone()
            if row and row[0]:
                cur.execute(
                    f'SELECT setval(%s, COALESCE((SELECT MAX(id) FROM {TARGET}."{table}"), 0) + 1, false)',
                    [row[0]],
                )
