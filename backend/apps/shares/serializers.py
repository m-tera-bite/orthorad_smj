from rest_framework import serializers

from .models import ReportShare, ShareEvent
from .services import can_manage_share, sharer_label


class ShareEventSerializer(serializers.ModelSerializer):
    kind_display = serializers.CharField(source="get_kind_display", read_only=True)

    class Meta:
        model = ShareEvent
        fields = ["id", "kind", "kind_display", "file_name", "actor_email", "created_at"]


class ReportShareSerializer(serializers.ModelSerializer):
    """A share as staff / partner clinics see it in the share history."""

    status = serializers.CharField(read_only=True)
    shared_by = serializers.SerializerMethodField()
    # "partner" when a partner clinic shared it, "staff" for OrthoRad staff.
    shared_by_role = serializers.SerializerMethodField()
    files = serializers.SerializerMethodField()
    events = ShareEventSerializer(many=True, read_only=True)
    can_manage = serializers.SerializerMethodField()

    def get_shared_by(self, obj):
        return sharer_label(obj)

    def get_shared_by_role(self, obj):
        return "partner" if obj.created_by_partner_id else "staff"

    def get_files(self, obj):
        return [
            {"id": f.id, "name": f.original_name or f.file.name.rsplit("/", 1)[-1]}
            for f in obj.files.all()
            if f.deleted_at is None
        ]

    def get_can_manage(self, obj):
        request = self.context.get("request")
        return bool(request and can_manage_share(request.user, obj))

    class Meta:
        model = ReportShare
        fields = [
            "id",
            "report",
            "recipient_email",
            "recipient_name",
            "message",
            "status",
            "shared_by",
            "shared_by_role",
            "created_by_email",
            "created_at",
            "expires_at",
            "revoked_at",
            "revoked_by_email",
            "first_accessed_at",
            "last_accessed_at",
            "files",
            "events",
            "can_manage",
        ]
        read_only_fields = fields


class ShareCreateSerializer(serializers.Serializer):
    report = serializers.IntegerField()
    recipient_email = serializers.EmailField()
    recipient_name = serializers.CharField(max_length=200, required=False, allow_blank=True)
    message = serializers.CharField(max_length=1000, required=False, allow_blank=True)
    file_ids = serializers.ListField(child=serializers.IntegerField(), allow_empty=False)


class ShareFilesSerializer(serializers.Serializer):
    file_ids = serializers.ListField(child=serializers.IntegerField(), allow_empty=False)
