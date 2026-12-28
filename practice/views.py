import json
from datetime import timedelta, timezone as dt_timezone

from django.http import JsonResponse
from django.shortcuts import render
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import ai
from .models import AIReport, PracticeSession
from .stats import ai_summary, dashboard

MAX_BODY = 64 * 1024
SOURCES = {c for c, _ in PracticeSession.INPUT_CHOICES}
META_KEYS = {"label", "song", "mode", "hand", "speed_percent", "bars", "title"}


def _error(message, status):
    return JsonResponse({"error": message}, status=status)


def _json_body(request):
    if len(request.body) > MAX_BODY:
        raise ValueError("Request is too large.")
    try:
        data = json.loads(request.body or b"{}")
    except json.JSONDecodeError as exc:
        raise ValueError("Request body must be JSON.") from exc
    if not isinstance(data, dict):
        raise ValueError("Request body must be a JSON object.")
    return data


def _int(value, hi=1_000_000):
    try:
        return max(0, min(hi, int(value)))
    except (TypeError, ValueError):
        return 0


def _float(value, lo, hi):
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return max(lo, min(hi, f)) if f == f else None  # drop NaN


def _pairs(value):
    out = []
    if isinstance(value, list):
        for item in value[:15]:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                out.append([str(item[0])[:60], _int(item[1], 100_000)])
    return out


def _tz(value):
    try:
        return max(-840, min(840, int(value)))
    except (TypeError, ValueError):
        return 0


def _clean_meta(value):
    meta = {}
    if isinstance(value, dict):
        for key in META_KEYS & value.keys():
            v = value[key]
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                meta[key] = v
            elif isinstance(v, list):
                meta[key] = [x for x in v[:4] if isinstance(x, (int, float, str))]
            else:
                meta[key] = str(v)[:200]
    return meta


@ensure_csrf_cookie
def index(request):
    return render(request, "practice/index.html")


@require_http_methods(["GET", "POST"])
def sessions(request):
    if request.method == "GET":
        items = PracticeSession.objects.all()[:50]
        return JsonResponse({"sessions": [
            {"id": s.id, "label": s.label, "activity": s.activity, "started_at": s.started_at.isoformat(),
             "duration_sec": s.duration_sec, "correct": s.correct, "wrong": s.wrong, "accuracy": s.accuracy,
             "input_source": s.input_source}
            for s in items
        ]})

    try:
        data = _json_body(request)
    except ValueError as exc:
        return _error(str(exc), 400)

    activity = str(data.get("activity", "")).strip()[:200]
    if not activity:
        return _error("activity is required.", 400)
    duration = _float(data.get("duration_sec"), 1, 6 * 3600) or 1
    now = timezone.now()
    started = parse_datetime(str(data.get("started_at", ""))) or (now - timedelta(seconds=duration))
    if timezone.is_naive(started):
        started = timezone.make_aware(started, dt_timezone.utc)
    started = min(started, now)

    details = data.get("details") if isinstance(data.get("details"), dict) else {}
    session = PracticeSession.objects.create(
        started_at=started,
        duration_sec=duration,
        activity=activity,
        lesson=str(data.get("lesson", ""))[:60],
        input_source=data.get("input_source") if data.get("input_source") in SOURCES else "screen",
        correct=_int(data.get("correct")),
        wrong=_int(data.get("wrong")),
        extra=_int(data.get("extra")),
        notes_played=_int(data.get("notes_played")),
        avg_response_ms=_float(data.get("avg_response_ms"), 0, 60_000),
        timing_mean_ms=_float(data.get("timing_mean_ms"), -5_000, 5_000),
        timing_mean_abs_ms=_float(data.get("timing_mean_abs_ms"), 0, 5_000),
        meta=_clean_meta(data.get("meta")),
        details={
            "response_first_half_ms": _float(details.get("response_first_half_ms"), 0, 60_000),
            "response_second_half_ms": _float(details.get("response_second_half_ms"), 0, 60_000),
            "early_notes": _int(details.get("early_notes")),
            "late_notes": _int(details.get("late_notes")),
            "confusions": _pairs(details.get("confusions")),
            "missed_targets": _pairs(details.get("missed_targets")),
        },
    )
    return JsonResponse({"id": session.id}, status=201)


@require_GET
def stats(request):
    days = _int(request.GET.get("days", 30), 365) or 30
    return JsonResponse(dashboard(days=days, tz_offset=_tz(request.GET.get("tz"))))


@require_GET
def reports(request):
    return JsonResponse({"reports": [
        {"id": r.id, "created_at": r.created_at.isoformat(), "content": r.content, "model": r.model}
        for r in AIReport.objects.all()[:10]
    ]})


@require_POST
def analyze(request):
    try:
        data = _json_body(request)
    except ValueError as exc:
        return _error(str(exc), 400)
    summary = ai_summary(days=30, tz_offset=_tz(data.get("tz")))
    if summary["totals"]["sessions"] == 0:
        return _error("There's no practice from the last 30 days yet. Do a few lessons, then ask again.", 400)
    try:
        content, model = ai.analyze(summary)
    except ai.AINotConfigured:
        return _error("AI analysis isn't set up yet. Add your ANTHROPIC_API_KEY to the .env file and restart the server.", 503)
    except ai.AIError as exc:
        return _error(str(exc), 502)
    report = AIReport.objects.create(content=content, model=model, period_days=30,
                                     session_count=summary["totals"]["sessions"], summary=summary)
    return JsonResponse({"id": report.id, "created_at": report.created_at.isoformat(), "content": content}, status=201)
