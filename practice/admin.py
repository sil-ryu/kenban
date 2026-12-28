from django.contrib import admin

from .models import AIReport, PracticeSession


@admin.register(PracticeSession)
class PracticeSessionAdmin(admin.ModelAdmin):
    list_display = ("started_at", "label", "input_source", "correct", "wrong", "duration_sec")
    list_filter = ("input_source", "lesson")
    search_fields = ("activity",)


@admin.register(AIReport)
class AIReportAdmin(admin.ModelAdmin):
    list_display = ("created_at", "model", "session_count")
