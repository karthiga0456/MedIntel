import re
from datetime import date, datetime
from typing import List, Optional
from pydantic import BaseModel, Field, field_validator

TIME_PATTERN = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
ALLOWED_FREQUENCIES = {
    "once_daily",
    "twice_daily",
    "three_times_daily",
    "four_times_daily",
    "every_6_hours",
    "every_8_hours",
    "every_12_hours",
    "weekly",
    "custom",
}
ALLOWED_FORMS = {"tablet", "capsule", "syrup", "injection", "drops", "inhaler", "ointment", "other"}


def _validate_timings_list(timings: List[str]) -> List[str]:
    if not timings:
        raise ValueError("At least one medication timing (HH:MM) is required.")
    cleaned = []
    seen = set()
    for t in timings:
        val = (t or "").strip()
        if not TIME_PATTERN.match(val):
            raise ValueError(f"Invalid timing '{val}'. Use 24-hour HH:MM format (e.g. 08:00, 20:30).")
        if val not in seen:
            seen.add(val)
            cleaned.append(val)
    return sorted(cleaned)


class MedicineReminderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    dosage: str = Field(..., min_length=1, max_length=100)
    form: str = Field(default="tablet", max_length=50)
    patient_id: Optional[str] = None
    prescription_id: Optional[str] = None
    frequency: str = Field(default="once_daily")
    start_date: date
    end_date: date
    timings: List[str] = Field(..., min_length=1)
    days_of_week: Optional[List[int]] = None
    total_quantity: int = Field(default=30, ge=0, le=10000)
    remaining_quantity: Optional[int] = Field(default=None, ge=0, le=10000)
    dose_quantity: int = Field(default=1, ge=1, le=100)
    refill_threshold: int = Field(default=5, ge=0, le=1000)
    instructions: Optional[str] = Field(default=None, max_length=1000)
    notes: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("name", "dosage")
    @classmethod
    def strip_required_text(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank.")
        return cleaned

    @field_validator("form")
    @classmethod
    def validate_form(cls, v: str) -> str:
        val = (v or "tablet").strip().lower()
        return val if val in ALLOWED_FORMS else "other"

    @field_validator("frequency")
    @classmethod
    def validate_frequency(cls, v: str) -> str:
        val = (v or "once_daily").strip().lower()
        if val not in ALLOWED_FREQUENCIES:
            raise ValueError(f"Unsupported frequency '{val}'.")
        return val

    @field_validator("timings")
    @classmethod
    def validate_timings(cls, v: List[str]) -> List[str]:
        return _validate_timings_list(v)

    @field_validator("days_of_week")
    @classmethod
    def validate_days_of_week(cls, v: Optional[List[int]]) -> Optional[List[int]]:
        if v is None or len(v) == 0:
            return None
        unique = sorted(set(v))
        for d in unique:
            if d < 0 or d > 6:
                raise ValueError("days_of_week values must be integers between 0 (Mon) and 6 (Sun).")
        return unique


class MedicineReminderUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=255)
    dosage: Optional[str] = Field(default=None, min_length=1, max_length=100)
    form: Optional[str] = Field(default=None, max_length=50)
    patient_id: Optional[str] = None
    prescription_id: Optional[str] = None
    frequency: Optional[str] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    timings: Optional[List[str]] = None
    days_of_week: Optional[List[int]] = None
    total_quantity: Optional[int] = Field(default=None, ge=0, le=10000)
    remaining_quantity: Optional[int] = Field(default=None, ge=0, le=10000)
    dose_quantity: Optional[int] = Field(default=None, ge=1, le=100)
    refill_threshold: Optional[int] = Field(default=None, ge=0, le=1000)
    instructions: Optional[str] = Field(default=None, max_length=1000)
    notes: Optional[str] = Field(default=None, max_length=1000)
    is_active: Optional[bool] = None

    @field_validator("timings")
    @classmethod
    def validate_timings(cls, v: Optional[List[str]]) -> Optional[List[str]]:
        if v is None:
            return None
        return _validate_timings_list(v)

    @field_validator("frequency")
    @classmethod
    def validate_frequency(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        val = v.strip().lower()
        if val not in ALLOWED_FREQUENCIES:
            raise ValueError(f"Unsupported frequency '{val}'.")
        return val


class RefillStockRequest(BaseModel):
    added_quantity: Optional[int] = Field(default=None, gt=0, le=10000)
    new_quantity: Optional[int] = Field(default=None, ge=0, le=10000)
    notes: Optional[str] = Field(default=None, max_length=500)


class DoseStatusUpdateRequest(BaseModel):
    status: str = Field(..., description="One of: taken, missed, pending")
    notes: Optional[str] = Field(default=None, max_length=500)

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: str) -> str:
        val = (v or "").strip().lower()
        if val not in {"taken", "missed", "pending"}:
            raise ValueError("Status must be 'taken', 'missed', or 'pending'.")
        return val


class ScheduleResponse(BaseModel):
    id: str
    medicine_id: str
    frequency: str
    start_date: date
    end_date: date
    timings: List[str]
    days_of_week: Optional[List[int]] = None
    notes: Optional[str] = None
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class MedicineItemResponse(BaseModel):
    id: str
    user_id: str
    patient_id: Optional[str] = None
    patient_name: Optional[str] = None
    formulary_medicine_id: Optional[str] = None
    prescription_id: Optional[str] = None
    name: str
    dosage: str
    form: str
    total_quantity: int
    remaining_quantity: int
    dose_quantity: int
    refill_threshold: int
    is_low_stock: bool
    instructions: Optional[str] = None
    is_active: bool
    created_at: datetime
    schedule: Optional[ScheduleResponse] = None
    adherence_percentage: Optional[float] = None


class ReminderEntryResponse(BaseModel):
    id: str
    schedule_id: str
    medicine_id: str
    patient_id: Optional[str] = None
    patient_name: Optional[str] = None
    medicine_name: str
    dosage: str
    form: str
    instructions: Optional[str] = None
    frequency: str
    scheduled_date: date
    scheduled_time: str
    scheduled_for: datetime
    status: str  # pending, taken, missed
    due_state: str  # overdue, due_soon, upcoming, completed, missed
    taken_at: Optional[datetime] = None
    notes: Optional[str] = None
    remaining_quantity: int
    refill_threshold: int
    is_low_stock: bool


class RefillReminderResponse(BaseModel):
    id: str
    medicine_id: str
    medicine_name: str
    dosage: str
    form: str
    patient_id: Optional[str] = None
    patient_name: Optional[str] = None
    remaining_quantity: int
    threshold_quantity: int
    status: str
    message: str
    created_at: datetime
    resolved_at: Optional[datetime] = None


class MedicineAdherenceBreakdown(BaseModel):
    medicine_id: str
    medicine_name: str
    dosage: str
    taken_count: int = 0
    missed_count: int = 0
    pending_count: int = 0
    overdue_count: int = 0
    adherence_percentage: Optional[float] = None


class AdherenceSummary(BaseModel):
    taken_count: int = 0
    missed_count: int = 0
    pending_count: int = 0
    overdue_count: int = 0
    total_logged: int = 0
    adherence_percentage: Optional[float] = None
    status_label: str = "No Logged Doses"
    per_medicine: List[MedicineAdherenceBreakdown] = Field(default_factory=list)


class ReminderNotificationItem(BaseModel):
    id: str
    title: str
    message: str
    category: str
    is_read: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class HistoryListResponse(BaseModel):
    items: List[ReminderEntryResponse] = Field(default_factory=list)
    adherence: AdherenceSummary = Field(default_factory=AdherenceSummary)


class ReminderDashboardResponse(BaseModel):
    upcoming_reminders: List[ReminderEntryResponse] = Field(default_factory=list)
    due_now_count: int = 0
    upcoming_today_count: int = 0
    medicines: List[MedicineItemResponse] = Field(default_factory=list)
    refill_reminders: List[RefillReminderResponse] = Field(default_factory=list)
    adherence: AdherenceSummary = Field(default_factory=AdherenceSummary)
    notifications: List[ReminderNotificationItem] = Field(default_factory=list)
