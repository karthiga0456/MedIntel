import io
import math
import os
import pathlib
import re
import uuid
from datetime import date, datetime, time
from typing import Optional, Tuple

from fastapi import HTTPException, status
from sqlalchemy import or_, desc
from sqlalchemy.orm import Session

from app.core.audit import log_audit_event
from app.core.logging import get_logger
from app.db.models import Patient, PatientMedicine, Prescription, User
from app.modules.digital_prescriptions.schemas import (
    DigitalPrescriptionListResponse,
    DigitalPrescriptionResponse,
    DigitalPrescriptionSummary,
)

try:
    from PIL import Image as _PilImage
    _PIL_AVAILABLE = True
except ImportError:
    _PIL_AVAILABLE = False

try:
    import pypdf as _pypdf
    _PYPDF_AVAILABLE = True
except ImportError:
    _PYPDF_AVAILABLE = False

logger = get_logger(__name__)

MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB

EXTENSION_MAP = {
    ".pdf": ("PDF", ".pdf", "application/pdf"),
    ".jpg": ("JPG", ".jpg", "image/jpeg"),
    ".jpeg": ("JPG", ".jpg", "image/jpeg"),
    ".png": ("PNG", ".png", "image/png"),
}

ALLOWED_MIME_BY_TYPE = {
    "PDF": {"application/pdf", "application/x-pdf", "application/octet-stream"},
    "JPG": {"image/jpeg", "image/jpg", "image/pjpeg", "application/octet-stream"},
    "PNG": {"image/png", "image/x-png", "application/octet-stream"},
}


class DigitalPrescriptionService:
    def get_storage_root(self) -> pathlib.Path:
        """Resolve private non-static storage directory for uploaded prescriptions."""
        if os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"):
            base = pathlib.Path("/tmp/data/uploads/prescriptions")
        else:
            base = pathlib.Path("./data/uploads/prescriptions")
        try:
            base.mkdir(parents=True, exist_ok=True)
            return base.resolve()
        except Exception:
            fallback = pathlib.Path("/tmp/data/uploads/prescriptions")
            fallback.mkdir(parents=True, exist_ok=True)
            return fallback.resolve()

    @staticmethod
    def sanitize_filename(filename: Optional[str]) -> str:
        base = os.path.basename((filename or "prescription").replace("\\", "/"))
        cleaned = re.sub(r"[^A-Za-z0-9._ \-]", "_", base).strip(" .")
        return (cleaned or "prescription")[:200]

    def validate_file(
        self,
        filename: Optional[str],
        content_type: Optional[str],
        content: bytes,
    ) -> Tuple[str, str, str, str]:
        """
        Validate extension, MIME type, size, magic bytes, and file structure.
        Returns (safe_original_name, file_type, canonical_ext, canonical_mime).
        """
        if not content or len(content) == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded prescription file is empty.",
            )

        if len(content) > MAX_FILE_SIZE_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="File size exceeds the maximum 10 MB limit.",
            )

        safe_name = self.sanitize_filename(filename)
        ext = os.path.splitext(safe_name)[1].lower()
        if ext not in EXTENSION_MAP:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported file format. Only PDF, JPG, and PNG files are allowed.",
            )

        file_type, canonical_ext, canonical_mime = EXTENSION_MAP[ext]

        if content_type:
            normalized_ct = content_type.split(";")[0].strip().lower()
            if normalized_ct and normalized_ct not in ALLOWED_MIME_BY_TYPE[file_type]:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"MIME type '{normalized_ct}' does not match {file_type} prescription format.",
                )

        # Magic-byte & structural validation
        if file_type == "PDF":
            if b"%PDF-" not in content[:1024]:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid PDF file: missing PDF signature.",
                )
            if _PYPDF_AVAILABLE:
                try:
                    reader = _pypdf.PdfReader(io.BytesIO(content), strict=False)
                    if len(reader.pages) < 1:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Invalid PDF file: document contains no pages.",
                        )
                except HTTPException:
                    raise
                except Exception as exc:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Corrupted or unreadable PDF prescription: {exc}",
                    )
        elif file_type == "PNG":
            if not content.startswith(b"\x89PNG\r\n\x1a\n"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid PNG file: signature mismatch.",
                )
            if _PIL_AVAILABLE:
                try:
                    img = _PilImage.open(io.BytesIO(content))
                    if img.format != "PNG":
                        raise ValueError("Image format mismatch")
                    img.verify()
                except Exception:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Invalid or corrupted PNG prescription image.",
                    )
        elif file_type == "JPG":
            if not content.startswith(b"\xff\xd8\xff"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid JPG/JPEG file: signature mismatch.",
                )
            if _PIL_AVAILABLE:
                try:
                    img = _PilImage.open(io.BytesIO(content))
                    if img.format != "JPEG":
                        raise ValueError("Image format mismatch")
                    img.verify()
                except Exception:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Invalid or corrupted JPG/JPEG prescription image.",
                    )

        return safe_name, file_type, canonical_ext, canonical_mime

    def _safe_file_path(self, stored_filename: str) -> pathlib.Path:
        root = self.get_storage_root()
        candidate = (root / os.path.basename(stored_filename)).resolve()
        if candidate.parent != root:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid prescription file reference.",
            )
        return candidate

    @staticmethod
    def _to_response(rx: Prescription, patient: Optional[Patient] = None) -> DigitalPrescriptionResponse:
        pt = patient or rx.patient
        return DigitalPrescriptionResponse(
            id=rx.id,
            patient_id=rx.patient_id,
            patient_name=rx.patient_name or (pt.name if pt else "Unknown Patient"),
            patient_uhid=pt.uhid if pt else None,
            user_id=rx.user_id,
            doctor_name=rx.doctor_name or rx.prescriber_name,
            prescription_date=rx.prescription_date,
            upload_date=rx.upload_date or rx.created_at,
            original_filename=rx.original_filename or "prescription",
            file_type=rx.file_type or "PDF",
            mime_type=rx.mime_type or "application/octet-stream",
            file_size=rx.file_size or 0,
            status=rx.status or "active",
            notes=rx.notes,
            view_url=f"/api/v1/prescriptions/{rx.id}/view",
            download_url=f"/api/v1/prescriptions/{rx.id}/download",
        )

    @staticmethod
    def _assert_access(rx: Optional[Prescription], current_user: User) -> Prescription:
        if not rx or not rx.is_digital_upload:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Digital prescription not found.",
            )
        if current_user.role != "admin" and rx.user_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied: you do not have permission to access this prescription.",
            )
        return rx

    def upload_prescription(
        self,
        db: Session,
        current_user: User,
        patient_id: str,
        doctor_name: str,
        filename: Optional[str],
        content_type: Optional[str],
        content: bytes,
        prescription_date_str: Optional[str] = None,
        notes: Optional[str] = None,
        ip_address: Optional[str] = None,
    ) -> DigitalPrescriptionResponse:
        clean_doctor = (doctor_name or "").strip()
        if len(clean_doctor) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Doctor name is required (at least 2 characters).",
            )

        patient = (
            db.query(Patient)
            .filter(Patient.id == patient_id, Patient.is_archived == False)  # noqa: E712
            .first()
        )
        if not patient:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Associated patient not found.",
            )

        parsed_rx_date: Optional[date] = None
        if prescription_date_str and prescription_date_str.strip():
            try:
                parsed_rx_date = date.fromisoformat(prescription_date_str.strip())
            except ValueError:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid prescription_date format. Expected YYYY-MM-DD.",
                )

        safe_name, file_type, canonical_ext, canonical_mime = self.validate_file(
            filename=filename,
            content_type=content_type,
            content=content,
        )

        stored_filename = f"{uuid.uuid4()}{canonical_ext}"
        dest_path = self._safe_file_path(stored_filename)
        try:
            dest_path.write_bytes(content)
        except Exception as exc:
            logger.error("Failed storing prescription file: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Could not save uploaded prescription file.",
            )

        now = datetime.utcnow()
        rx = Prescription(
            patient_id=patient.id,
            user_id=current_user.id,
            patient_name=patient.name,
            prescriber_name=clean_doctor,
            doctor_name=clean_doctor,
            issue_date=datetime.combine(parsed_rx_date, time.min) if parsed_rx_date else now,
            prescription_date=parsed_rx_date,
            upload_date=now,
            original_filename=safe_name,
            stored_filename=stored_filename,
            file_path=str(dest_path),
            file_type=file_type,
            mime_type=canonical_mime,
            file_size=len(content),
            is_digital_upload=True,
            status="active",
            notes=(notes or "").strip() or None,
        )
        try:
            db.add(rx)
            db.commit()
            db.refresh(rx)
        except Exception as exc:
            db.rollback()
            if dest_path.exists():
                dest_path.unlink(missing_ok=True)
            logger.error("Database failure saving prescription: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Could not save prescription metadata.",
            )

        log_audit_event(
            db,
            user_id=current_user.id,
            action="PRESCRIPTION_UPLOADED",
            resource="prescription",
            resource_id=rx.id,
            result="SUCCESS",
            ip_address=ip_address,
        )
        return self._to_response(rx, patient)

    def list_prescriptions(
        self,
        db: Session,
        current_user: User,
        search: Optional[str] = None,
        patient_id: Optional[str] = None,
        file_type: Optional[str] = None,
        date_from: Optional[date] = None,
        date_to: Optional[date] = None,
        page: int = 1,
        size: int = 20,
    ) -> DigitalPrescriptionListResponse:
        base_q = db.query(Prescription).filter(Prescription.is_digital_upload == True)  # noqa: E712
        if current_user.role != "admin":
            base_q = base_q.filter(Prescription.user_id == current_user.id)

        # Compute summary stats across the user's authorized scope
        all_scoped = base_q.all()
        summary = DigitalPrescriptionSummary(
            total_uploads=len(all_scoped),
            pdf_count=sum(1 for r in all_scoped if (r.file_type or "").upper() == "PDF"),
            image_count=sum(1 for r in all_scoped if (r.file_type or "").upper() in ("JPG", "PNG")),
            patient_count=len({r.patient_id for r in all_scoped if r.patient_id}),
        )

        q = base_q.outerjoin(Patient, Prescription.patient_id == Patient.id)

        if patient_id:
            q = q.filter(Prescription.patient_id == patient_id)

        if file_type and file_type.upper() != "ALL":
            normalized_ft = file_type.upper()
            if normalized_ft == "IMAGES":
                q = q.filter(Prescription.file_type.in_(["JPG", "PNG"]))
            else:
                q = q.filter(Prescription.file_type == normalized_ft)

        if search and search.strip():
            pat = f"%{search.strip()}%"
            q = q.filter(
                or_(
                    Prescription.patient_name.ilike(pat),
                    Prescription.doctor_name.ilike(pat),
                    Prescription.prescriber_name.ilike(pat),
                    Prescription.original_filename.ilike(pat),
                    Prescription.notes.ilike(pat),
                    Patient.name.ilike(pat),
                    Patient.uhid.ilike(pat),
                )
            )

        if date_from:
            q = q.filter(Prescription.upload_date >= datetime.combine(date_from, time.min))
        if date_to:
            q = q.filter(Prescription.upload_date <= datetime.combine(date_to, time.max))

        total = q.count()
        pages = max(1, math.ceil(total / size)) if size > 0 else 1
        offset = (page - 1) * size
        rows = q.order_by(desc(Prescription.upload_date), desc(Prescription.created_at)).offset(offset).limit(size).all()

        return DigitalPrescriptionListResponse(
            items=[self._to_response(r) for r in rows],
            total=total,
            page=page,
            size=size,
            pages=pages,
            summary=summary,
        )

    def get_prescription(
        self,
        db: Session,
        prescription_id: str,
        current_user: User,
    ) -> DigitalPrescriptionResponse:
        rx = db.query(Prescription).filter(Prescription.id == prescription_id).first()
        rx = self._assert_access(rx, current_user)
        return self._to_response(rx)

    def get_prescription_file(
        self,
        db: Session,
        prescription_id: str,
        current_user: User,
        action: str = "PRESCRIPTION_VIEWED",
        ip_address: Optional[str] = None,
    ) -> Tuple[pathlib.Path, DigitalPrescriptionResponse]:
        rx = db.query(Prescription).filter(Prescription.id == prescription_id).first()
        rx = self._assert_access(rx, current_user)

        if not rx.stored_filename:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Prescription file metadata is missing.",
            )

        file_path = self._safe_file_path(rx.stored_filename)
        if not file_path.exists() and rx.file_path:
            # Check stored absolute/relative fallback only if inside storage root
            alt = pathlib.Path(rx.file_path).resolve()
            if alt.parent == self.get_storage_root() and alt.exists():
                file_path = alt

        if not file_path.exists() or not file_path.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Prescription file could not be found in secure storage.",
            )

        log_audit_event(
            db,
            user_id=current_user.id,
            action=action,
            resource="prescription",
            resource_id=rx.id,
            result="SUCCESS",
            ip_address=ip_address,
        )
        return file_path, self._to_response(rx)

    def delete_prescription(
        self,
        db: Session,
        prescription_id: str,
        current_user: User,
        ip_address: Optional[str] = None,
    ) -> None:
        rx = db.query(Prescription).filter(Prescription.id == prescription_id).first()
        rx = self._assert_access(rx, current_user)

        stored_filename = rx.stored_filename
        # Unlink any medicine reminder items referencing this prescription
        db.query(PatientMedicine).filter(PatientMedicine.prescription_id == rx.id).update(
            {"prescription_id": None}, synchronize_session=False
        )
        db.delete(rx)
        db.commit()

        if stored_filename:
            try:
                file_path = self._safe_file_path(stored_filename)
                if file_path.exists():
                    file_path.unlink(missing_ok=True)
            except Exception as exc:
                logger.warning("Could not remove deleted prescription file %s: %s", stored_filename, exc)

        log_audit_event(
            db,
            user_id=current_user.id,
            action="PRESCRIPTION_DELETED",
            resource="prescription",
            resource_id=prescription_id,
            result="SUCCESS",
            ip_address=ip_address,
        )


digital_prescription_service = DigitalPrescriptionService()
