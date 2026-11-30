from urllib.parse import quote

from rest_framework import serializers
from .models import Appointment, Report, ReportFile, Service, ServiceCategory


class ServiceCategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = ServiceCategory
        fields = ["id", "name"]


class ServiceSerializer(serializers.ModelSerializer):
    category = ServiceCategorySerializer(read_only=True)

    class Meta:
        model = Service
        fields = ["id", "name", "description", "duration_minutes", "category"]


class ReportFileSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()
    download_url = serializers.SerializerMethodField()

    def get_url(self, obj):
        try:
            return obj.file.url if obj.file else None
        except Exception:
            return None

    def get_download_url(self, obj):
        """Signed URL that makes the browser save the file instead of
        opening it (Content-Disposition: attachment), under its original
        name. Only cloud storage can sign that header into the URL; with
        local file storage this is None and the frontend downloads `url`
        itself."""
        if not obj.file:
            return None
        storage = obj.file.storage
        if storage.__class__.__name__ != "GoogleCloudStorage":
            return None
        name = obj.original_name or obj.file.name.rsplit("/", 1)[-1]
        ascii_name = name.encode("ascii", "ignore").decode() or "archivo"
        ascii_name = ascii_name.replace('"', "").replace("\\", "")
        disposition = (
            f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(name)}'
        )
        try:
            return storage.url(obj.file.name, parameters={"response_disposition": disposition})
        except Exception:
            return None

    class Meta:
        model = ReportFile
        fields = ["id", "original_name", "url", "download_url", "uploaded_at", "status"]


class ReportSerializer(serializers.ModelSerializer):
    files = serializers.SerializerMethodField()

    def get_files(self, obj):
        # Staff see every file regardless of status (pending/failed included,
        # so a stuck upload is visible); everyone else (partner portal via
        # this serializer, and the public guest lookup which queries
        # ReportFile directly) only ever sees files that finished storing —
        # a pending/failed row has no real, retrievable URL yet.
        request = self.context.get("request")
        is_staff = bool(request and request.user.is_authenticated and request.user.is_staff)
        qs = obj.files.all() if is_staff else obj.files.filter(status=ReportFile.Status.STORED)
        return ReportFileSerializer(qs, many=True, context=self.context).data

    class Meta:
        model = Report
        fields = ["id", "appointment", "files", "emitted_at", "uploaded_at", "created_at"]
        read_only_fields = ["emitted_at", "uploaded_at", "created_at"]


class AppointmentSerializer(serializers.ModelSerializer):
    services = serializers.PrimaryKeyRelatedField(
        many=True, queryset=Service.objects.all(), required=False
    )
    # Legacy single-service input, still accepted so an old cached booking
    # page keeps working; new clients send `services`. Output is the first
    # service (same as before for single-service appointments).
    service = serializers.PrimaryKeyRelatedField(
        queryset=Service.objects.all(), required=False, allow_null=True
    )
    # Comma-joined names of all services — every list/detail screen reads
    # this one string, so they show multi-service appointments unchanged.
    service_name = serializers.CharField(source="service_names", read_only=True)
    # Same names as a list, so screens can show one service per line.
    service_list = serializers.SerializerMethodField()

    def get_service_list(self, obj):
        return [s.name for s in obj.service_list]
    referring_partner_name = serializers.CharField(
        source="referring_partner.name", read_only=True, default=None
    )
    report = serializers.SerializerMethodField()
    report_access_code = serializers.SerializerMethodField()

    def get_report(self, obj):
        try:
            return ReportSerializer(obj.report, context=self.context).data
        except Report.DoesNotExist:
            return None

    def get_report_access_code(self, obj):
        # Staff-only, even though this serializer is also used by the public
        # (AllowAny) booking endpoint — never expose a patient's access code
        # to an unauthenticated request.
        request = self.context.get("request")
        if not (request and request.user.is_authenticated and request.user.is_staff):
            return None
        report = getattr(obj, "report", None)
        return report.access_code if report else None

    def validate_status(self, value):
        """Only clinic staff may set or change the status (public booking
        always starts as 'pending')."""
        request = self.context.get("request")
        if (
            request is None
            or not request.user.is_authenticated
            or not request.user.is_staff
        ):
            raise serializers.ValidationError(
                "Solo el personal puede cambiar el estado de una cita."
            )
        return value

    def validate(self, attrs):
        services = attrs.pop("services", None)
        legacy = attrs.pop("service", None)
        # Form-encoded requests read a missing `services` as [] rather than
        # absent, so fall back to the legacy field whenever the list is empty.
        if not services and legacy is not None:
            services = [legacy]
        if services is not None:
            # Drop duplicates (the first one also fills the legacy column).
            services = list(dict.fromkeys(services))
            if not services:
                raise serializers.ValidationError(
                    {"services": "Selecciona al menos un servicio."}
                )
            attrs["services"] = services
        elif self.instance is None:
            raise serializers.ValidationError(
                {"services": "Selecciona al menos un servicio."}
            )
        return attrs

    def _save_services(self, appointment, services):
        if services is not None:
            appointment.services.set(services)

    def create(self, validated_data):
        services = validated_data.pop("services")
        validated_data["service"] = services[0]
        appointment = super().create(validated_data)
        self._save_services(appointment, services)
        return appointment

    def update(self, instance, validated_data):
        services = validated_data.pop("services", None)
        if services is not None:
            validated_data["service"] = services[0]
        appointment = super().update(instance, validated_data)
        self._save_services(appointment, services)
        return appointment

    def to_representation(self, instance):
        data = super().to_representation(instance)
        service_list = instance.service_list
        data["services"] = [s.id for s in service_list]
        data["service"] = service_list[0].id if service_list else None
        return data

    def validate_referring_partner(self, value):
        """Only clinic staff may attach a referring partner (public booking
        must not be able to tag appointments onto a partner clinic)."""
        request = self.context.get("request")
        if value is not None and (
            request is None
            or not request.user.is_authenticated
            or not request.user.is_staff
        ):
            raise serializers.ValidationError(
                "Solo el personal puede asignar una clínica referente."
            )
        return value

    class Meta:
        model = Appointment
        fields = [
            "id",
            "patient_name",
            "patient_email",
            "patient_phone",
            "date_of_birth",
            "services",
            "service",
            "service_name",
            "service_list",
            "referring_partner",
            "referring_partner_name",
            "scheduled_at",
            "notes",
            "room",
            "status",
            "created_at",
            "report",
            "report_access_code",
        ]
        read_only_fields = ["created_at"]
