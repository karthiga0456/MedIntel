from datetime import date, datetime, time, timedelta
from typing import Dict, List, Optional

from fastapi import HTTPException, status
from sqlalchemy import asc, desc
from sqlalchemy.orm import Session

from app.core.audit import log_audit_event
from app.core.logging import get_logger
from app.db.models import (
    MedicationHistory,
    MedicationSchedule,
    Medicine,
    Notification,
    Patient,
    PatientMedicine,
    Prescription,
    RefillReminder,
    User,
)
from app.modules.medicine_reminders.schemas import (
    AdherenceSummary,
    DoseStatusUpdateRequest,
    HistoryListResponse,
    MedicineAdherenceBreakdown,
    MedicineItemResponse,
    MedicineReminderCreate,
    MedicineReminderUpdate,
    RefillReminderResponse,
    RefillStockRequest,
    ReminderDashboardResponse,
    ReminderEntryResponse,
    ReminderNotificationItem,
    ScheduleResponse,
)

logger = get_logger(__name__)

MAX_SCHEDULE_SPAN_DAYS = 365
MATERIALIZE_HORIZON_DAYS = 45


class MedicineReminderService:
    @staticmethod
    def _now_local(tz_offset_minutes: Optional[int] = None) -> datetime:
        """
        Compute wall-clock local time matching user's browser if tz_offset_minutes is provided,
        otherwise fall back to server local time.
        Note: JS Date.getTimezoneOffset() returns UTC - local in minutes (e.g. -330 for IST).
        """
        if tz_offset_minutes is not None:
            return datetime.utcnow() - timedelta(minutes=tz_offset_minutes)
        return datetime.now()

    @staticmethod
    def _assert_user_access(owner_id: str, current_user: User, resource_name: str = "record") -> None:
        if current_user.role != "admin" and owner_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied: you do not have permission to access this {resource_name}.",
            )

    @staticmethod
    def _validate_dates(start_date: date, end_date: date) -> None:
        if end_date < start_date:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="End date must be on or after start date.",
            )
        if (end_date - start_date).days > MAX_SCHEDULE_SPAN_DAYS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Schedule duration cannot exceed {MAX_SCHEDULE_SPAN_DAYS} days.",
            )

    @staticmethod
    def _validate_links(
        db: Session,
        current_user: User,
        patient_id: Optional[str],
        prescription_id: Optional[str],
    ) -> Optional[Patient]:
        patient = None
        if patient_id:
            patient = (
                db.query(Patient)
                .filter(Patient.id == patient_id, Patient.is_archived == False)  # noqa: E712
                .first()
            )
            if not patient:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Selected patient was not found.",
                )
        if prescription_id:
            rx = db.query(Prescription).filter(Prescription.id == prescription_id).first()
            if not rx:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Linked prescription was not found.",
                )
            if current_user.role != "admin" and rx.user_id and rx.user_id != current_user.id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Access denied: you cannot link another user's prescription.",
                )
        return patient

    def _generate_schedule_entries(
        self,
        db: Session,
        schedule: MedicationSchedule,
        reference_date: Optional[date] = None,
    ) -> int:
        """
        Idempotently generate pending MedicationHistory slots for a schedule
        from max(start_date, today - 0) up to min(end_date, horizon).
        Preserves any existing taken/missed/pending entries.
        """
        if not schedule.is_active:
            return 0

        today = reference_date or date.today()
        gen_start = schedule.start_date
        gen_end = min(schedule.end_date, max(today, schedule.start_date) + timedelta(days=MATERIALIZE_HORIZON_DAYS))
        if gen_end < gen_start:
            return 0

        existing_keys = {
            (row.scheduled_date, row.scheduled_time)
            for row in db.query(MedicationHistory.scheduled_date, MedicationHistory.scheduled_time)
            .filter(
                MedicationHistory.schedule_id == schedule.id,
                MedicationHistory.scheduled_date >= gen_start,
                MedicationHistory.scheduled_date <= gen_end,
            )
            .all()
        }

        allowed_days = set(schedule.days_of_week) if schedule.days_of_week else None
        if schedule.frequency == "weekly" and not allowed_days:
            allowed_days = {schedule.start_date.weekday()}

        created_count = 0
        curr = gen_start
        while curr <= gen_end:
            if allowed_days is None or curr.weekday() in allowed_days:
                for t_str in (schedule.timings or []):
                    if (curr, t_str) in existing_keys:
                        continue
                    hour, minute = map(int, t_str.split(":"))
                    scheduled_dt = datetime.combine(curr, time(hour=hour, minute=minute))
                    entry = MedicationHistory(
                        schedule_id=schedule.id,
                        medicine_id=schedule.medicine_id,
                        user_id=schedule.user_id,
                        patient_id=schedule.patient_id,
                        scheduled_date=curr,
                        scheduled_time=t_str,
                        scheduled_for=scheduled_dt,
                        status="pending",
                    )
                    db.add(entry)
                    existing_keys.add((curr, t_str))
                    created_count += 1
            curr += timedelta(days=1)

        if created_count > 0:
            db.commit()
        return created_count

    def _sync_refill_state(self, db: Session, med: PatientMedicine) -> Optional[RefillReminder]:
        """Ensure RefillReminder state accurately matches med.remaining_quantity vs refill_threshold."""
        active_refills = (
            db.query(RefillReminder)
            .filter(
                RefillReminder.medicine_id == med.id,
                RefillReminder.status.in_(["active", "acknowledged"]),
            )
            .all()
        )

        if not med.is_active:
            return None

        if med.remaining_quantity <= med.refill_threshold:
            msg = (
                f"Low supply alert for {med.name} ({med.dosage}): "
                f"only {med.remaining_quantity} {med.form}(s) remaining "
                f"(refill threshold: {med.refill_threshold})."
            )
            if active_refills:
                primary = active_refills[0]
                primary.remaining_quantity = med.remaining_quantity
                primary.threshold_quantity = med.refill_threshold
                primary.message = msg
                db.commit()
                return primary

            refill = RefillReminder(
                medicine_id=med.id,
                user_id=med.user_id,
                patient_id=med.patient_id,
                remaining_quantity=med.remaining_quantity,
                threshold_quantity=med.refill_threshold,
                status="active",
                message=msg,
            )
            db.add(refill)
            db.commit()
            db.refresh(refill)
            return refill
        else:
            # Supply is above threshold — resolve any stale active reminders automatically
            if active_refills:
                now = datetime.utcnow()
                for r in active_refills:
                    r.status = "refilled"
                    r.remaining_quantity = med.remaining_quantity
                    r.resolved_at = now
                db.commit()
            return None

    def sync_and_check_notifications(
        self,
        db: Session,
        current_user: User,
        window_minutes: int = 90,
        tz_offset_minutes: Optional[int] = None,
    ) -> List[ReminderNotificationItem]:
        """
        1. Materialize upcoming reminder slots for active schedules.
        2. Generate deduplicated Notification records for upcoming medication timings.
        3. Generate deduplicated RefillReminder & Notification records for low stock.
        """
        now_local = self._now_local(tz_offset_minutes)

        meds_q = db.query(PatientMedicine).filter(PatientMedicine.is_active == True)  # noqa: E712
        if current_user.role != "admin":
            meds_q = meds_q.filter(PatientMedicine.user_id == current_user.id)
        meds = meds_q.all()

        for med in meds:
            for sched in med.schedules:
                if sched.is_active:
                    self._generate_schedule_entries(db, sched, reference_date=now_local.date())
            refill = self._sync_refill_state(db, med)
            if refill and refill.last_notified_at is None:
                notif = Notification(
                    user_id=med.user_id,
                    title=f"Refill Needed: {med.name} ({med.dosage})",
                    message=refill.message,
                    category="REMINDER",
                    is_read=False,
                )
                db.add(notif)
                refill.last_notified_at = datetime.utcnow()
                db.commit()

        # Check upcoming/due pending doses within [now - 30m, now + window_minutes]
        window_start = now_local - timedelta(minutes=30)
        window_end = now_local + timedelta(minutes=window_minutes)
        pending_q = (
            db.query(MedicationHistory)
            .join(PatientMedicine, MedicationHistory.medicine_id == PatientMedicine.id)
            .filter(
                PatientMedicine.is_active == True,  # noqa: E712
                MedicationHistory.status == "pending",
                MedicationHistory.notified_at.is_(None),
                MedicationHistory.scheduled_for >= window_start,
                MedicationHistory.scheduled_for <= window_end,
            )
        )
        if current_user.role != "admin":
            pending_q = pending_q.filter(MedicationHistory.user_id == current_user.id)

        due_entries = pending_q.all()
        if due_entries:
            now_utc = datetime.utcnow()
            for entry in due_entries:
                med = entry.medicine
                pt_prefix = f"[{entry.patient.name}] " if entry.patient else ""
                notif = Notification(
                    user_id=entry.user_id,
                    title=f"Medicine Due: {med.name} ({med.dosage})",
                    message=(
                        f"{pt_prefix}Scheduled for {entry.scheduled_time} on {entry.scheduled_date.isoformat()}. "
                        f"{med.instructions or f'Take {med.dose_quantity} {med.form}(s).'}"
                    ),
                    category="REMINDER",
                    is_read=False,
                )
                db.add(notif)
                entry.notified_at = now_utc
            db.commit()

        notif_q = db.query(Notification).filter(Notification.category == "REMINDER")
        if current_user.role != "admin":
            notif_q = notif_q.filter(Notification.user_id == current_user.id)
        notifs = notif_q.order_by(desc(Notification.created_at)).limit(20).all()
        return [ReminderNotificationItem.model_validate(n) for n in notifs]

    @staticmethod
    def _compute_due_state(entry: MedicationHistory, now_local: datetime) -> str:
        if entry.status == "taken":
            return "completed"
        if entry.status == "missed":
            return "missed"
        diff_seconds = (entry.scheduled_for - now_local).total_seconds()
        if diff_seconds < -1800:  # > 30 mins past scheduled time
            return "overdue"
        if diff_seconds <= 3600:  # within 60 mins (including up to 30m overdue)
            return "due_soon"
        return "upcoming"

    def _entry_to_response(self, entry: MedicationHistory, now_local: datetime) -> ReminderEntryResponse:
        med = entry.medicine
        sched = entry.schedule
        pt = entry.patient
        return ReminderEntryResponse(
            id=entry.id,
            schedule_id=entry.schedule_id,
            medicine_id=entry.medicine_id,
            patient_id=entry.patient_id,
            patient_name=pt.name if pt else None,
            medicine_name=med.name if med else "Medicine",
            dosage=med.dosage if med else "",
            form=med.form if med else "tablet",
            instructions=med.instructions if med else None,
            frequency=sched.frequency if sched else "custom",
            scheduled_date=entry.scheduled_date,
            scheduled_time=entry.scheduled_time,
            scheduled_for=entry.scheduled_for,
            status=entry.status,
            due_state=self._compute_due_state(entry, now_local),
            taken_at=entry.taken_at,
            notes=entry.notes,
            remaining_quantity=med.remaining_quantity if med else 0,
            refill_threshold=med.refill_threshold if med else 0,
            is_low_stock=(med.remaining_quantity <= med.refill_threshold) if med else False,
        )

    def _medicine_to_response(
        self,
        med: PatientMedicine,
        adherence_map: Optional[Dict[str, Optional[float]]] = None,
    ) -> MedicineItemResponse:
        active_sched = next((s for s in med.schedules if s.is_active), None) or (med.schedules[0] if med.schedules else None)
        return MedicineItemResponse(
            id=med.id,
            user_id=med.user_id,
            patient_id=med.patient_id,
            patient_name=med.patient.name if med.patient else None,
            formulary_medicine_id=med.formulary_medicine_id,
            prescription_id=med.prescription_id,
            name=med.name,
            dosage=med.dosage,
            form=med.form,
            total_quantity=med.total_quantity,
            remaining_quantity=med.remaining_quantity,
            dose_quantity=med.dose_quantity,
            refill_threshold=med.refill_threshold,
            is_low_stock=med.remaining_quantity <= med.refill_threshold,
            instructions=med.instructions,
            is_active=med.is_active,
            created_at=med.created_at,
            schedule=ScheduleResponse.model_validate(active_sched) if active_sched else None,
            adherence_percentage=(adherence_map or {}).get(med.id),
        )

    def _compute_adherence(
        self,
        entries: List[MedicationHistory],
        now_local: datetime,
    ) -> AdherenceSummary:
        taken = 0
        missed = 0
        pending = 0
        overdue = 0
        by_med: Dict[str, Dict] = {}

        for e in entries:
            med_id = e.medicine_id
            if med_id not in by_med:
                by_med[med_id] = {
                    "medicine_id": med_id,
                    "medicine_name": e.medicine.name if e.medicine else "Medicine",
                    "dosage": e.medicine.dosage if e.medicine else "",
                    "taken": 0,
                    "missed": 0,
                    "pending": 0,
                    "overdue": 0,
                }
            bucket = by_med[med_id]
            if e.status == "taken":
                taken += 1
                bucket["taken"] += 1
            elif e.status == "missed":
                missed += 1
                bucket["missed"] += 1
            else:
                if e.scheduled_for < now_local - timedelta(minutes=30):
                    overdue += 1
                    bucket["overdue"] += 1
                else:
                    pending += 1
                    bucket["pending"] += 1

        total_logged = taken + missed
        adherence_pct = round((taken / total_logged) * 100.0, 1) if total_logged > 0 else None

        if adherence_pct is None:
            status_label = "No Logged Doses"
        elif adherence_pct >= 85.0:
            status_label = "Excellent"
        elif adherence_pct >= 65.0:
            status_label = "Fair"
        else:
            status_label = "Needs Attention"

        per_med = []
        for b in by_med.values():
            logged = b["taken"] + b["missed"]
            pct = round((b["taken"] / logged) * 100.0, 1) if logged > 0 else None
            per_med.append(
                MedicineAdherenceBreakdown(
                    medicine_id=b["medicine_id"],
                    medicine_name=b["medicine_name"],
                    dosage=b["dosage"],
                    taken_count=b["taken"],
                    missed_count=b["missed"],
                    pending_count=b["pending"],
                    overdue_count=b["overdue"],
                    adherence_percentage=pct,
                )
            )

        return AdherenceSummary(
            taken_count=taken,
            missed_count=missed,
            pending_count=pending,
            overdue_count=overdue,
            total_logged=total_logged,
            adherence_percentage=adherence_pct,
            status_label=status_label,
            per_medicine=per_med,
        )

    def create_medicine_with_schedule(
        self,
        db: Session,
        current_user: User,
        data: MedicineReminderCreate,
        ip_address: Optional[str] = None,
    ) -> MedicineItemResponse:
        self._validate_dates(data.start_date, data.end_date)
        self._validate_links(db, current_user, data.patient_id, data.prescription_id)

        remaining = data.remaining_quantity if data.remaining_quantity is not None else data.total_quantity
        total_qty = max(data.total_quantity, remaining)

        # Optionally match formulary medicine by generic/brand name
        formulary_match = db.query(Medicine).filter(Medicine.generic_name.ilike(data.name)).first()

        med = PatientMedicine(
            user_id=current_user.id,
            patient_id=data.patient_id,
            formulary_medicine_id=formulary_match.id if formulary_match else None,
            prescription_id=data.prescription_id,
            name=data.name,
            dosage=data.dosage,
            form=data.form,
            total_quantity=total_qty,
            remaining_quantity=remaining,
            dose_quantity=data.dose_quantity,
            refill_threshold=data.refill_threshold,
            instructions=(data.instructions or "").strip() or None,
            is_active=True,
        )
        db.add(med)
        db.commit()
        db.refresh(med)

        schedule = MedicationSchedule(
            medicine_id=med.id,
            user_id=current_user.id,
            patient_id=data.patient_id,
            frequency=data.frequency,
            start_date=data.start_date,
            end_date=data.end_date,
            timings=data.timings,
            days_of_week=data.days_of_week,
            notes=(data.notes or "").strip() or None,
            is_active=True,
        )
        db.add(schedule)
        db.commit()
        db.refresh(schedule)

        self._generate_schedule_entries(db, schedule, reference_date=data.start_date)
        refill = self._sync_refill_state(db, med)
        if refill and refill.last_notified_at is None:
            db.add(
                Notification(
                    user_id=current_user.id,
                    title=f"Refill Needed: {med.name} ({med.dosage})",
                    message=refill.message,
                    category="REMINDER",
                    is_read=False,
                )
            )
            refill.last_notified_at = datetime.utcnow()
            db.commit()

        db.refresh(med)
        log_audit_event(
            db,
            user_id=current_user.id,
            action="MEDICINE_REMINDER_CREATED",
            resource="patient_medicine",
            resource_id=med.id,
            result="SUCCESS",
            ip_address=ip_address,
        )
        return self._medicine_to_response(med)

    def list_medicines(
        self,
        db: Session,
        current_user: User,
        patient_id: Optional[str] = None,
        active_only: bool = False,
        tz_offset_minutes: Optional[int] = None,
    ) -> List[MedicineItemResponse]:
        q = db.query(PatientMedicine)
        if current_user.role != "admin":
            q = q.filter(PatientMedicine.user_id == current_user.id)
        if patient_id:
            q = q.filter(PatientMedicine.patient_id == patient_id)
        if active_only:
            q = q.filter(PatientMedicine.is_active == True)  # noqa: E712

        meds = q.order_by(desc(PatientMedicine.created_at)).all()
        now_local = self._now_local(tz_offset_minutes)
        all_hist_q = db.query(MedicationHistory)
        if current_user.role != "admin":
            all_hist_q = all_hist_q.filter(MedicationHistory.user_id == current_user.id)
        adherence = self._compute_adherence(all_hist_q.all(), now_local)
        adherence_map = {item.medicine_id: item.adherence_percentage for item in adherence.per_medicine}
        return [self._medicine_to_response(m, adherence_map) for m in meds]

    def update_medicine_with_schedule(
        self,
        db: Session,
        current_user: User,
        medicine_id: str,
        data: MedicineReminderUpdate,
        tz_offset_minutes: Optional[int] = None,
    ) -> MedicineItemResponse:
        med = db.query(PatientMedicine).filter(PatientMedicine.id == medicine_id).first()
        if not med:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Medicine not found.")
        self._assert_user_access(med.user_id, current_user, "medicine")

        payload = data.model_dump(exclude_unset=True)
        if "patient_id" in payload or "prescription_id" in payload:
            self._validate_links(
                db,
                current_user,
                payload.get("patient_id", med.patient_id),
                payload.get("prescription_id", med.prescription_id),
            )

        for field in [
            "name", "dosage", "form", "patient_id", "prescription_id",
            "total_quantity", "remaining_quantity", "dose_quantity",
            "refill_threshold", "instructions", "is_active",
        ]:
            if field in payload and payload[field] is not None:
                setattr(med, field, payload[field])
        if med.remaining_quantity > med.total_quantity:
            med.total_quantity = med.remaining_quantity

        sched = next((s for s in med.schedules if s.is_active), None) or (med.schedules[0] if med.schedules else None)
        schedule_changed = False
        if sched:
            new_start = payload.get("start_date", sched.start_date)
            new_end = payload.get("end_date", sched.end_date)
            self._validate_dates(new_start, new_end)
            for s_field in ["frequency", "start_date", "end_date", "timings", "days_of_week", "notes", "is_active", "patient_id"]:
                if s_field in payload and (payload[s_field] is not None or s_field in ("days_of_week", "notes", "patient_id")):
                    if s_field in payload:
                        setattr(sched, s_field, payload[s_field])
                        schedule_changed = True
            if "is_active" in payload and payload["is_active"] is False:
                sched.is_active = False
                schedule_changed = True

        db.commit()

        if sched and schedule_changed:
            now_local = self._now_local(tz_offset_minutes)
            # Clear unlogged future pending slots so edited timings cleanly replace them
            db.query(MedicationHistory).filter(
                MedicationHistory.schedule_id == sched.id,
                MedicationHistory.status == "pending",
                MedicationHistory.scheduled_for >= now_local,
            ).delete(synchronize_session=False)
            db.commit()
            if med.is_active and sched.is_active:
                self._generate_schedule_entries(db, sched, reference_date=now_local.date())

        self._sync_refill_state(db, med)
        db.refresh(med)
        return self._medicine_to_response(med)

    def delete_medicine(
        self,
        db: Session,
        current_user: User,
        medicine_id: str,
        ip_address: Optional[str] = None,
    ) -> None:
        med = db.query(PatientMedicine).filter(PatientMedicine.id == medicine_id).first()
        if not med:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Medicine not found.")
        self._assert_user_access(med.user_id, current_user, "medicine")

        db.delete(med)
        db.commit()
        log_audit_event(
            db,
            user_id=current_user.id,
            action="MEDICINE_REMINDER_DELETED",
            resource="patient_medicine",
            resource_id=medicine_id,
            result="SUCCESS",
            ip_address=ip_address,
        )

    def refill_medicine(
        self,
        db: Session,
        current_user: User,
        medicine_id: str,
        data: RefillStockRequest,
        ip_address: Optional[str] = None,
    ) -> MedicineItemResponse:
        med = db.query(PatientMedicine).filter(PatientMedicine.id == medicine_id).first()
        if not med:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Medicine not found.")
        self._assert_user_access(med.user_id, current_user, "medicine")

        if data.new_quantity is not None:
            med.remaining_quantity = data.new_quantity
        elif data.added_quantity is not None:
            med.remaining_quantity += data.added_quantity
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Provide either added_quantity or new_quantity to refill supply.",
            )

        if med.remaining_quantity > med.total_quantity:
            med.total_quantity = med.remaining_quantity

        db.commit()
        self._sync_refill_state(db, med)
        db.refresh(med)

        log_audit_event(
            db,
            user_id=current_user.id,
            action="MEDICINE_REFILLED",
            resource="patient_medicine",
            resource_id=med.id,
            result="SUCCESS",
            ip_address=ip_address,
        )
        return self._medicine_to_response(med)

    def get_upcoming_reminders(
        self,
        db: Session,
        current_user: User,
        hours_ahead: int = 48,
        patient_id: Optional[str] = None,
        include_overdue: bool = True,
        tz_offset_minutes: Optional[int] = None,
    ) -> List[ReminderEntryResponse]:
        now_local = self._now_local(tz_offset_minutes)
        self.sync_and_check_notifications(db, current_user, tz_offset_minutes=tz_offset_minutes)

        start_bound = datetime.combine(now_local.date(), time.min) if include_overdue else now_local - timedelta(minutes=30)
        end_bound = now_local + timedelta(hours=hours_ahead)

        q = (
            db.query(MedicationHistory)
            .join(PatientMedicine, MedicationHistory.medicine_id == PatientMedicine.id)
            .filter(
                PatientMedicine.is_active == True,  # noqa: E712
                MedicationHistory.status == "pending",
                MedicationHistory.scheduled_for >= start_bound,
                MedicationHistory.scheduled_for <= end_bound,
            )
        )
        if current_user.role != "admin":
            q = q.filter(MedicationHistory.user_id == current_user.id)
        if patient_id:
            q = q.filter(MedicationHistory.patient_id == patient_id)

        rows = q.order_by(asc(MedicationHistory.scheduled_for)).limit(100).all()
        return [self._entry_to_response(r, now_local) for r in rows]

    def mark_dose_status(
        self,
        db: Session,
        current_user: User,
        entry_id: str,
        data: DoseStatusUpdateRequest,
        tz_offset_minutes: Optional[int] = None,
        ip_address: Optional[str] = None,
    ) -> ReminderEntryResponse:
        entry = db.query(MedicationHistory).filter(MedicationHistory.id == entry_id).first()
        if not entry:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Reminder entry not found.")
        self._assert_user_access(entry.user_id, current_user, "medication reminder")

        med = entry.medicine
        previous_status = entry.status
        new_status = data.status

        if previous_status != new_status and med:
            if new_status == "taken" and previous_status != "taken":
                med.remaining_quantity = max(0, med.remaining_quantity - med.dose_quantity)
            elif previous_status == "taken" and new_status != "taken":
                med.remaining_quantity = min(med.total_quantity, med.remaining_quantity + med.dose_quantity)

        entry.status = new_status
        entry.taken_at = datetime.utcnow() if new_status == "taken" else None
        if data.notes is not None:
            entry.notes = data.notes.strip() or None

        db.commit()

        if med:
            refill = self._sync_refill_state(db, med)
            if refill and refill.last_notified_at is None:
                db.add(
                    Notification(
                        user_id=med.user_id,
                        title=f"Refill Needed: {med.name} ({med.dosage})",
                        message=refill.message,
                        category="REMINDER",
                        is_read=False,
                    )
                )
                refill.last_notified_at = datetime.utcnow()
                db.commit()

        db.refresh(entry)
        log_audit_event(
            db,
            user_id=current_user.id,
            action=f"MEDICATION_MARKED_{new_status.upper()}",
            resource="medication_history",
            resource_id=entry.id,
            result="SUCCESS",
            ip_address=ip_address,
        )
        now_local = self._now_local(tz_offset_minutes)
        return self._entry_to_response(entry, now_local)

    def get_history_and_adherence(
        self,
        db: Session,
        current_user: User,
        medicine_id: Optional[str] = None,
        patient_id: Optional[str] = None,
        status_filter: Optional[str] = None,
        date_from: Optional[date] = None,
        date_to: Optional[date] = None,
        tz_offset_minutes: Optional[int] = None,
    ) -> HistoryListResponse:
        now_local = self._now_local(tz_offset_minutes)

        base_q = db.query(MedicationHistory)
        if current_user.role != "admin":
            base_q = base_q.filter(MedicationHistory.user_id == current_user.id)
        if medicine_id:
            base_q = base_q.filter(MedicationHistory.medicine_id == medicine_id)
        if patient_id:
            base_q = base_q.filter(MedicationHistory.patient_id == patient_id)
        if date_from:
            base_q = base_q.filter(MedicationHistory.scheduled_date >= date_from)
        if date_to:
            base_q = base_q.filter(MedicationHistory.scheduled_date <= date_to)

        # Compute adherence across the filtered window (before status-only filtering)
        adherence = self._compute_adherence(base_q.all(), now_local)

        q = base_q
        if status_filter and status_filter.lower() != "all":
            q = q.filter(MedicationHistory.status == status_filter.lower())
        else:
            # Show logged doses + today's/recent doses up to tomorrow so history isn't flooded with far-future pending
            cutoff = now_local + timedelta(days=1)
            q = q.filter(MedicationHistory.scheduled_for <= cutoff)

        rows = q.order_by(desc(MedicationHistory.scheduled_for)).limit(200).all()
        return HistoryListResponse(
            items=[self._entry_to_response(r, now_local) for r in rows],
            adherence=adherence,
        )

    def list_refill_reminders(
        self,
        db: Session,
        current_user: User,
        status_filter: Optional[str] = "active",
    ) -> List[RefillReminderResponse]:
        q = db.query(RefillReminder).join(PatientMedicine, RefillReminder.medicine_id == PatientMedicine.id)
        if current_user.role != "admin":
            q = q.filter(RefillReminder.user_id == current_user.id)
        if status_filter and status_filter.lower() != "all":
            if status_filter.lower() == "open":
                q = q.filter(RefillReminder.status.in_(["active", "acknowledged"]))
            else:
                q = q.filter(RefillReminder.status == status_filter.lower())

        rows = q.order_by(desc(RefillReminder.created_at)).all()
        return [
            RefillReminderResponse(
                id=r.id,
                medicine_id=r.medicine_id,
                medicine_name=r.medicine.name if r.medicine else "Medicine",
                dosage=r.medicine.dosage if r.medicine else "",
                form=r.medicine.form if r.medicine else "tablet",
                patient_id=r.patient_id,
                patient_name=r.patient.name if r.patient else None,
                remaining_quantity=r.remaining_quantity,
                threshold_quantity=r.threshold_quantity,
                status=r.status,
                message=r.message,
                created_at=r.created_at,
                resolved_at=r.resolved_at,
            )
            for r in rows
        ]

    def update_refill_status(
        self,
        db: Session,
        current_user: User,
        refill_id: str,
        new_status: str,
    ) -> RefillReminderResponse:
        refill = db.query(RefillReminder).filter(RefillReminder.id == refill_id).first()
        if not refill:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Refill reminder not found.")
        self._assert_user_access(refill.user_id, current_user, "refill reminder")

        refill.status = new_status
        if new_status in ("dismissed", "refilled"):
            refill.resolved_at = datetime.utcnow()
        db.commit()
        db.refresh(refill)
        return RefillReminderResponse(
            id=refill.id,
            medicine_id=refill.medicine_id,
            medicine_name=refill.medicine.name if refill.medicine else "Medicine",
            dosage=refill.medicine.dosage if refill.medicine else "",
            form=refill.medicine.form if refill.medicine else "tablet",
            patient_id=refill.patient_id,
            patient_name=refill.patient.name if refill.patient else None,
            remaining_quantity=refill.remaining_quantity,
            threshold_quantity=refill.threshold_quantity,
            status=refill.status,
            message=refill.message,
            created_at=refill.created_at,
            resolved_at=refill.resolved_at,
        )

    def get_dashboard(
        self,
        db: Session,
        current_user: User,
        patient_id: Optional[str] = None,
        tz_offset_minutes: Optional[int] = None,
    ) -> ReminderDashboardResponse:
        now_local = self._now_local(tz_offset_minutes)
        notifications = self.sync_and_check_notifications(
            db, current_user, tz_offset_minutes=tz_offset_minutes
        )
        upcoming = self.get_upcoming_reminders(
            db,
            current_user,
            hours_ahead=48,
            patient_id=patient_id,
            include_overdue=True,
            tz_offset_minutes=tz_offset_minutes,
        )
        due_now_count = sum(1 for r in upcoming if r.due_state in ("overdue", "due_soon"))
        upcoming_today_count = sum(1 for r in upcoming if r.scheduled_date == now_local.date())
        medicines = self.list_medicines(
            db, current_user, patient_id=patient_id, tz_offset_minutes=tz_offset_minutes
        )
        refills = self.list_refill_reminders(db, current_user, status_filter="open")
        history_res = self.get_history_and_adherence(
            db, current_user, patient_id=patient_id, tz_offset_minutes=tz_offset_minutes
        )

        return ReminderDashboardResponse(
            upcoming_reminders=upcoming,
            due_now_count=due_now_count,
            upcoming_today_count=upcoming_today_count,
            medicines=medicines,
            refill_reminders=refills,
            adherence=history_res.adherence,
            notifications=notifications,
        )


medicine_reminder_service = MedicineReminderService()
