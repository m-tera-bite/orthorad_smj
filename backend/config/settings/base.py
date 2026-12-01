from pathlib import Path
from decouple import config

BASE_DIR = Path(__file__).resolve().parent.parent.parent

# Postgres schema the app reads/writes. Empty (the default) means Postgres'
# normal search_path, i.e. the `public` schema where production data lives.
# Set DB_SCHEMA=staging to work against the isolated staging copy instead
# (see `python manage.py setup_staging`).
DB_SCHEMA = config("DB_SCHEMA", default="")


def apply_db_schema(db_config):
    """Pins the connection's search_path to DB_SCHEMA — and *only* that
    schema, with no fallback to `public`, so a table missing from staging
    errors out instead of silently touching production data. Requires a
    session-mode connection (Supabase session pooler on port 5432 or a
    direct connection); the transaction pooler (6543) drops this option."""
    if not DB_SCHEMA:
        return db_config
    if not DB_SCHEMA.isidentifier() or DB_SCHEMA.lower() == "public":
        raise ValueError(f"DB_SCHEMA inválido: {DB_SCHEMA!r}")
    db_config.setdefault("OPTIONS", {})["options"] = f"-c search_path={DB_SCHEMA}"
    return db_config


# Folder prefix for uploaded files, so a non-production schema never writes
# into (or collides with) production's paths in a shared bucket — staging
# ids overlap with production ids. Empty in production: paths unchanged.
STORAGE_PREFIX = f"{DB_SCHEMA}/" if DB_SCHEMA else ""


SECRET_KEY = config("SECRET_KEY", default="change-me-in-production")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # Third-party
    "rest_framework",
    "corsheaders",
    "storages",
    # Local
    "apps.core",
    "apps.appointments",
    "apps.portal",
    "apps.partners",
    "apps.audit",
    "apps.shares",
]

MIDDLEWARE = [
    "apps.core.middleware.CanonicalHostRedirectMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "es-mx"
TIME_ZONE = "America/Mexico_City"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STATICFILES_DIRS = [BASE_DIR / "static"]

STORAGES = {
    "default": {
        "BACKEND": "django.core.files.storage.FileSystemStorage",
    },
    "staticfiles": {
        "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
    },
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

SUPABASE_URL = config("SUPABASE_URL")
# Service-role key (Supabase dashboard → Settings → API). Optional: used to
# provision partner-clinic logins from the staff dashboard. Keep it secret.
SUPABASE_SERVICE_ROLE_KEY = config("SUPABASE_SERVICE_ROLE_KEY", default="")

# Outgoing email (result-ready notifications) — sent via a Gmail account
# using an app password, not the account password.
EMAIL_HOST = config("EMAIL_HOST", default="smtp.gmail.com")
EMAIL_PORT = config("EMAIL_PORT", default=587, cast=int)
EMAIL_USE_TLS = config("EMAIL_USE_TLS", default=True, cast=bool)
EMAIL_HOST_USER = config("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = config("EMAIL_APP_PASSWORD", default="")
DEFAULT_FROM_EMAIL = config("DEFAULT_FROM_EMAIL", default=EMAIL_HOST_USER)
# Absolute base URL used to build links/images embedded in outgoing emails.
SITE_URL = config("SITE_URL", default="https://orthorad-smj.com")

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "apps.portal.auth.SupabaseJWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": (
        "rest_framework.permissions.IsAuthenticatedOrReadOnly",
    ),
    "DEFAULT_THROTTLE_RATES": {
        # Public guest results lookup (DOB + access code) — scoped to just
        # that view, not a global throttle.
        "portal_lookup": "10/hour",
        # Public shared-report endpoints (code request / verification).
        "share_code": "10/hour",
        "share_verify": "30/hour",
    },
}
