from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.db.models import User
from app.db.session import get_db
from app.modules.medicine_reminders.schemas import (
    DoseStatusUpdateRequest,
    HistoryListResponse,
    MedicineItemResponse,
    MedicineReminderCreate,
    MedicineReminderUpdate,
    RefillReminderResponse,
    RefillStockRequest,
    ReminderDashboardResponse,
    ReminderEntryResponse,
    ReminderNotificationItem,
)
from app.modules.medicine_reminders.service import medicine_reminder_service

router = APIRouter()


@router.get("/dashboard", response_model=ReminderDashboardResponse)
def get_reminders_dashboard(
    patient_id: Optional[str] = Query(None),
    tz_offset_minutes: Optional[int] = Query(None, description="Browser Date.getTimezoneOffset() minutes"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retrieve complete Medicine Reminder dashboard summary, upcoming doses, refills, and adherence."""
    return medicine_reminder_service.get_dashboard(
        db=db,
        current_user=current_user,
        patient_id=patient_id,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.post("/medicines", response_model=MedicineItemResponse)
def add_medicine_and_schedule(
    data: MedicineReminderCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Manually add a medicine with dosage, frequency, dates, timings, and refill threshold."""
    ip_address = request.client.host if request and request.client else None
    return medicine_reminder_service.create_medicine_with_schedule(
        db=db,
        current_user=current_user,
        data=data,
        ip_address=ip_address,
    )


@router.get("/medicines", response_model=List[MedicineItemResponse])
def list_tracked_medicines(
    patient_id: Optional[str] = Query(None),
    active_only: bool = Query(False),
    tz_offset_minutes: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List manually tracked medicines and their configured schedules."""
    return medicine_reminder_service.list_medicines(
        db=db,
        current_user=current_user,
        patient_id=patient_id,
        active_only=active_only,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.put("/medicines/{medicine_id}", response_model=MedicineItemResponse)
def update_tracked_medicine(
    medicine_id: str,
    data: MedicineReminderUpdate,
    tz_offset_minutes: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Update a tracked medicine or its medication schedule."""
    return medicine_reminder_service.update_medicine_with_schedule(
        db=db,
        current_user=current_user,
        medicine_id=medicine_id,
        data=data,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.delete("/medicines/{medicine_id}")
def delete_tracked_medicine(
    medicine_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a tracked medicine along with its schedule, history, and refill reminders."""
    ip_address = request.client.host if request and request.client else None
    medicine_reminder_service.delete_medicine(
        db=db,
        current_user=current_user,
        medicine_id=medicine_id,
        ip_address=ip_address,
    )
    return {"success": True, "message": "Medicine and reminder schedule deleted."}


@router.post("/medicines/{medicine_id}/refill", response_model=MedicineItemResponse)
def refill_medicine_supply(
    medicine_id: str,
    data: RefillStockRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Restock a medicine supply and automatically resolve active low-stock refill alerts."""
    ip_address = request.client.host if request and request.client else None
    return medicine_reminder_service.refill_medicine(
        db=db,
        current_user=current_user,
        medicine_id=medicine_id,
        data=data,
        ip_address=ip_address,
    )


@router.get("/upcoming", response_model=List[ReminderEntryResponse])
def get_upcoming_reminders(
    hours_ahead: int = Query(48, ge=1, le=720),
    patient_id: Optional[str] = Query(None),
    include_overdue: bool = Query(True),
    tz_offset_minutes: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Fetch upcoming and due medication reminder slots."""
    return medicine_reminder_service.get_upcoming_reminders(
        db=db,
        current_user=current_user,
        hours_ahead=hours_ahead,
        patient_id=patient_id,
        include_overdue=include_overdue,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.post("/history/{entry_id}/status", response_model=ReminderEntryResponse)
@router.patch("/history/{entry_id}/status", response_model=ReminderEntryResponse)
def mark_reminder_status(
    entry_id: str,
    data: DoseStatusUpdateRequest,
    request: Request,
    tz_offset_minutes: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Mark a scheduled medication dose as 'taken', 'missed', or 'pending'."""
    ip_address = request.client.host if request and request.client else None
    return medicine_reminder_service.mark_dose_status(
        db=db,
        current_user=current_user,
        entry_id=entry_id,
        data=data,
        tz_offset_minutes=tz_offset_minutes,
        ip_address=ip_address,
    )


@router.get("/history", response_model=HistoryListResponse)
def get_medication_history(
    medicine_id: Optional[str] = Query(None),
    patient_id: Optional[str] = Query(None),
    status: Optional[str] = Query(None, description="taken, missed, pending, or all"),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    tz_offset_minutes: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retrieve medication history logs and adherence statistics."""
    return medicine_reminder_service.get_history_and_adherence(
        db=db,
        current_user=current_user,
        medicine_id=medicine_id,
        patient_id=patient_id,
        status_filter=status,
        date_from=date_from,
        date_to=date_to,
        tz_offset_minutes=tz_offset_minutes,
    )


@router.get("/refills", response_model=List[RefillReminderResponse])
def list_refill_reminders(
    status: Optional[str] = Query("open", description="active, acknowledged, refilled, dismissed, open, or all"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List low-supply refill reminders for tracked medicines."""
    return medicine_reminder_service.list_refill_reminders(
        db=db,
        current_user=current_user,
        status_filter=status,
    )


@router.post("/refills/{refill_id}/acknowledge", response_model=RefillReminderResponse)
def acknowledge_refill(
    refill_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Mark a refill reminder as acknowledged."""
    return medicine_reminder_service.update_refill_status(db, current_user, refill_id, "acknowledged")


@router.post("/refills/{refill_id}/dismiss", response_model=RefillReminderResponse)
def dismiss_refill(
    refill_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Dismiss an active refill reminder."""
    return medicine_reminder_service.update_refill_status(db, current_user, refill_id, "dismissed")


@router.get("/notifications", response_model=List[ReminderNotificationItem])
@router.post("/check-notifications", response_model=List[ReminderNotificationItem])
def check_and_get_reminder_notifications(
    window_minutes: int = Query(90, ge=5, le=1440),
    tz_offset_minutes: Optional[int] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Generate and return deduplicated medication timing & refill notifications for the user."""
    return medicine_reminder_service.sync_and_check_notifications(
        db=db,
        current_user=current_user,
        window_minutes=window_minutes,
        tz_offset_minutes=tz_offset_minutes,
    )
