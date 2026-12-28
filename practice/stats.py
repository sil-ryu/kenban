"""Turn raw practice sessions into dashboard numbers and a compact summary for the AI teacher."""
from collections import Counter, defaultdict
from datetime import timedelta

from django.utils import timezone

from .models import AIReport, PracticeSession


def _accuracy(correct, wrong):
    return round(correct / (correct + wrong), 3) if correct + wrong else None


def _mean(values):
    values = [v for v in values if v is not None]
    return round(sum(values) / len(values), 1) if values else None


def _local_date(dt, tz_offset_min):
    # tz_offset_min follows JavaScript's getTimezoneOffset(): minutes *behind* UTC.
    return (dt - timedelta(minutes=tz_offset_min)).date()


def _pairs(sessions, key):
    counter = Counter()
    for s in sessions:
        for item in (s.details or {}).get(key, []):
            if isinstance(item, (list, tuple)) and len(item) == 2:
                counter[str(item[0])] += int(item[1])
    return counter


def _streak(tz_offset):
    dates = {_local_date(d, tz_offset) for d in PracticeSession.objects.values_list("started_at", flat=True)}
    today = _local_date(timezone.now(), tz_offset)
    day = today if today in dates else today - timedelta(days=1)
    streak = 0
    while day in dates:
        streak += 1
        day -= timedelta(days=1)
    return streak


def _daily_minutes(sessions, tz_offset, days=14):
    today = _local_date(timezone.now(), tz_offset)
    by_day = defaultdict(float)
    for s in sessions:
        by_day[_local_date(s.started_at, tz_offset)] += s.duration_sec / 60
    return [
        {"date": (today - timedelta(days=i)).isoformat(), "minutes": round(by_day.get(today - timedelta(days=i), 0.0), 1)}
        for i in range(days - 1, -1, -1)
    ]


def dashboard(days=30, tz_offset=0):
    now = timezone.now()
    sessions = list(PracticeSession.objects.filter(started_at__gte=now - timedelta(days=max(days, 14))))
    week = [s for s in sessions if s.started_at >= now - timedelta(days=7)]
    return {
        "totals": {
            "minutes_week": round(sum(s.duration_sec for s in week) / 60, 1),
            "sessions_week": len(week),
            "accuracy_week": _accuracy(sum(s.correct for s in week), sum(s.wrong for s in week)),
            "streak_days": _streak(tz_offset),
        },
        "daily": _daily_minutes(sessions, tz_offset),
        "confusions": _pairs(sessions, "confusions").most_common(10),
        "recent": [
            {
                "label": s.label,
                "activity": s.activity,
                "started_at": s.started_at.isoformat(),
                "minutes": round(s.duration_sec / 60, 1),
                "accuracy": s.accuracy,
                "correct": s.correct,
                "wrong": s.wrong,
                "input_source": s.input_source,
            }
            for s in sessions[:20]
        ],
    }


def ai_summary(days=30, tz_offset=0):
    """Compact, model-friendly summary of recent practice. No audio, no personal data."""
    now = timezone.now()
    sessions = list(PracticeSession.objects.filter(started_at__gte=now - timedelta(days=days)).order_by("started_at"))

    groups = defaultdict(list)
    for s in sessions:
        groups[s.activity].append(s)

    activities = []
    for activity, items in groups.items():
        half = max(1, len(items) // 2)
        early, late = items[:half], items[half:] or items[:half]
        entry = {
            "activity": activity,
            "label": items[-1].label,
            "sessions": len(items),
            "minutes": round(sum(s.duration_sec for s in items) / 60, 1),
            "accuracy_overall": _accuracy(sum(s.correct for s in items), sum(s.wrong for s in items)),
            "accuracy_earlier_sessions": _accuracy(sum(s.correct for s in early), sum(s.wrong for s in early)),
            "accuracy_recent_sessions": _accuracy(sum(s.correct for s in late), sum(s.wrong for s in late)),
            "avg_ms_to_find_keys_earlier": _mean([s.avg_response_ms for s in early]),
            "avg_ms_to_find_keys_recent": _mean([s.avg_response_ms for s in late]),
            "last_practised": _local_date(items[-1].started_at, tz_offset).isoformat(),
        }
        timing = [s for s in items if s.timing_mean_abs_ms is not None]
        if timing:
            entry["timing_avg_abs_offset_ms_earlier"] = _mean([s.timing_mean_abs_ms for s in timing[: max(1, len(timing) // 2)]])
            entry["timing_avg_abs_offset_ms_recent"] = _mean([s.timing_mean_abs_ms for s in timing[max(1, len(timing) // 2):]] or [timing[-1].timing_mean_abs_ms])
            entry["timing_tendency_ms"] = _mean([s.timing_mean_ms for s in timing])  # negative = rushing
            entry["extra_wrong_notes_in_play_along"] = sum(s.extra for s in items)
        speeds = sorted({(s.meta or {}).get("speed_percent") for s in items if (s.meta or {}).get("speed_percent")})
        if speeds:
            entry["song_speeds_used_percent"] = speeds
        missed = _pairs(items, "missed_targets").most_common(5)
        if missed:
            entry["most_missed"] = missed
        activities.append(entry)
    activities.sort(key=lambda a: a["minutes"], reverse=True)

    sources = Counter()
    for s in sessions:
        sources[s.input_source] += round(s.duration_sec / 60, 1)

    last_report = AIReport.objects.first()
    return {
        "period_days": days,
        "today": _local_date(now, tz_offset).isoformat(),
        "totals": {
            "sessions": len(sessions),
            "minutes": round(sum(s.duration_sec for s in sessions) / 60, 1),
            "days_practised": len({_local_date(s.started_at, tz_offset) for s in sessions}),
            "accuracy": _accuracy(sum(s.correct for s in sessions), sum(s.wrong for s in sessions)),
            "current_streak_days": _streak(tz_offset),
        },
        "daily_minutes_last_14_days": _daily_minutes(sessions, tz_offset),
        "minutes_by_input": dict(sources),
        "activities": activities[:25],
        "top_note_confusions": _pairs(sessions, "confusions").most_common(10),
        "previous_report": (
            {"date": _local_date(last_report.created_at, tz_offset).isoformat(), "text": last_report.content[:1500]}
            if last_report else None
        ),
    }
