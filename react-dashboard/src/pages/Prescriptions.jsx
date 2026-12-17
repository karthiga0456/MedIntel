import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FileText,
  FilePdf,
  FileImage,
  UploadSimple,
  DownloadSimple,
  Eye,
  Trash,
  MagnifyingGlass,
  Funnel,
  Plus,
  User,
  Users,
  WarningCircle,
  X,
  Alarm,
  CheckCircle,
  Spinner,
} from '@phosphor-icons/react';
import { api } from '../services/api';
import { useToast } from '../contexts/ToastContext';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'];

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function PrescriptionSkeleton() {
  return (
    <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="skeleton skeleton-title" style={{ width: '55%' }} />
        <div className="skeleton" style={{ width: '56px', height: '24px', borderRadius: '4px' }} />
      </div>
      <div className="skeleton skeleton-text" style={{ width: '75%' }} />
      <div className="skeleton skeleton-text" style={{ width: '60%' }} />
      <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
        <div className="skeleton skeleton-btn" style={{ width: '80px', height: '32px' }} />
        <div className="skeleton skeleton-btn" style={{ width: '96px', height: '32px' }} />
      </div>
    </div>
  );
}

export default function Prescriptions() {
  const toast = useToast();
  const navigate = useNavigate();

  const [prescriptions, setPrescriptions] = useState([]);
  const [summary, setSummary] = useState({ total_uploads: 0, pdf_count: 0, image_count: 0, patient_count: 0 });
  const [patients, setPatients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Search & filters
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterPatient, setFilterPatient] = useState('');
  const [filterType, setFilterType] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [viewMode, setViewMode] = useState('cards'); // 'cards' | 'table'
  const debounceRef = useRef(null);

  // Upload modal
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadForm, setUploadForm] = useState({
    patient_id: '',
    doctor_name: '',
    prescription_date: '',
    notes: '',
  });
  const [formErrors, setFormErrors] = useState({});

  // Quick-add patient inline inside upload modal
  const [showQuickPatient, setShowQuickPatient] = useState(false);
  const [creatingPatient, setCreatingPatient] = useState(false);
  const [quickPatient, setQuickPatient] = useState({
    name: '',
    age: '',
    gender: 'MALE',
    village: '',
    phone: '',
  });

  // Preview modal
  const [previewItem, setPreviewItem] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);

  useEffect(() => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedSearch(search), 350);
    return () => clearTimeout(debounceRef.current);
  }, [search]);

  const loadPatients = useCallback(async () => {
    try {
      const res = await api.patients.list({ size: 100 });
      setPatients(res?.items || []);
    } catch (err) {
      console.warn('Could not load patient dropdown list:', err);
    }
  }, []);

  const loadPrescriptions = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.prescriptions.list({
        search: debouncedSearch.trim() || undefined,
        patient_id: filterPatient || undefined,
        file_type: filterType !== 'ALL' ? filterType : undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        size: 50,
      });
      setPrescriptions(res?.items || []);
      setSummary(res?.summary || { total_uploads: 0, pdf_count: 0, image_count: 0, patient_count: 0 });
    } catch (err) {
      setError(err.message || 'Failed to load digital prescriptions.');
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, filterPatient, filterType, dateFrom, dateTo]);

  useEffect(() => {
    loadPatients();
  }, [loadPatients]);

  useEffect(() => {
    loadPrescriptions();
  }, [loadPrescriptions]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const validatePickedFile = (file) => {
    if (!file) return 'Please select a prescription file.';
    const lower = (file.name || '').toLowerCase();
    const validExt = ALLOWED_EXTENSIONS.some(ext => lower.endsWith(ext));
    if (!validExt) {
      return 'Invalid file format. Only PDF, JPG, and PNG files are allowed.';
    }
    if (file.size === 0) {
      return 'Selected file is empty.';
    }
    if (file.size > MAX_FILE_BYTES) {
      return 'File exceeds the 10 MB maximum size limit.';
    }
    return null;
  };

  const handleFilePick = (file) => {
    if (!file) return;
    const fileErr = validatePickedFile(file);
    if (fileErr) {
      setSelectedFile(null);
      setFormErrors(prev => ({ ...prev, file: fileErr }));
      toast.error(fileErr, 'Invalid File');
      return;
    }
    setSelectedFile(file);
    setFormErrors(prev => ({ ...prev, file: undefined }));
  };

  const resetUploadModal = () => {
    setSelectedFile(null);
    setUploadForm({ patient_id: '', doctor_name: '', prescription_date: '', notes: '' });
    setFormErrors({});
    setShowQuickPatient(false);
    setQuickPatient({ name: '', age: '', gender: 'MALE', village: '', phone: '' });
  };

  const handleCreateQuickPatient = async () => {
    if (!quickPatient.name.trim() || !quickPatient.village.trim()) {
      toast.warning('Enter patient name and village/ward to register.', 'Patient Details Needed');
      return;
    }
    try {
      setCreatingPatient(true);
      const created = await api.patients.create({
        name: quickPatient.name.trim(),
        age: quickPatient.age ? parseInt(quickPatient.age, 10) : 30,
        gender: quickPatient.gender,
        village: quickPatient.village.trim(),
        phone: quickPatient.phone.trim() || undefined,
      });
      await loadPatients();
      setUploadForm(prev => ({ ...prev, patient_id: created.id }));
      setFormErrors(prev => ({ ...prev, patient_id: undefined }));
      setShowQuickPatient(false);
      setQuickPatient({ name: '', age: '', gender: 'MALE', village: '', phone: '' });
      toast.success(`Patient "${created.name}" registered and selected.`, 'Patient Registered');
    } catch (err) {
      toast.error(err.message || 'Could not register patient.', 'Patient Creation Failed');
    } finally {
      setCreatingPatient(false);
    }
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    const errors = {};
    if (!uploadForm.patient_id) errors.patient_id = 'Please select a patient.';
    if (!uploadForm.doctor_name.trim() || uploadForm.doctor_name.trim().length < 2) {
      errors.doctor_name = 'Doctor name is required (at least 2 characters).';
    }
    const fileErr = validatePickedFile(selectedFile);
    if (fileErr) errors.file = fileErr;

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    try {
      setUploading(true);
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('patient_id', uploadForm.patient_id);
      fd.append('doctor_name', uploadForm.doctor_name.trim());
      if (uploadForm.prescription_date) fd.append('prescription_date', uploadForm.prescription_date);
      if (uploadForm.notes.trim()) fd.append('notes', uploadForm.notes.trim());

      await api.prescriptions.upload(fd);
      setShowUploadModal(false);
      resetUploadModal();
      await loadPrescriptions();
      toast.success('Prescription uploaded and stored securely.', 'Upload Complete');
    } catch (err) {
      toast.error(err.message || 'Failed to upload prescription.', 'Upload Error');
    } finally {
      setUploading(false);
    }
  };

  const handleOpenPreview = async (rx) => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setPreviewItem(rx);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const { blob } = await api.prescriptions.fetchFileBlob(rx.id, 'view');
      const objUrl = URL.createObjectURL(blob);
      setPreviewUrl(objUrl);
    } catch (err) {
      setPreviewError(err.message || 'Failed to load prescription preview.');
      toast.error(err.message || 'Unable to preview prescription.', 'Access Error');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleClosePreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setPreviewItem(null);
    setPreviewError(null);
  };

  const handleDownload = async (rx) => {
    try {
      setDownloadingId(rx.id);
      const { blob } = await api.prescriptions.fetchFileBlob(rx.id, 'download');
      const objUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objUrl;
      link.download = rx.original_filename || `prescription-${rx.id}.${(rx.file_type || 'pdf').toLowerCase()}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      toast.success(`Downloaded ${rx.original_filename}`, 'Download Started');
    } catch (err) {
      toast.error(err.message || 'Download failed.', 'Download Error');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await api.prescriptions.delete(deleteTarget.id);
      if (previewItem && previewItem.id === deleteTarget.id) handleClosePreview();
      setDeleteTarget(null);
      await loadPrescriptions();
      toast.success('Prescription permanently deleted.', 'Deleted');
    } catch (err) {
      toast.error(err.message || 'Failed to delete prescription.', 'Delete Failed');
    } finally {
      setDeleting(false);
    }
  };

  const clearFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setFilterPatient('');
    setFilterType('ALL');
    setDateFrom('');
    setDateTo('');
  };

  const hasActiveFilters = Boolean(search || filterPatient || filterType !== 'ALL' || dateFrom || dateTo);

  const getFileBadge = (type) => {
    const upper = (type || '').toUpperCase();
    if (upper === 'PDF') return <span className="badge badge-danger"><FilePdf size={12} weight="bold" /> PDF</span>;
    if (upper === 'PNG') return <span className="badge badge-primary"><FileImage size={12} weight="bold" /> PNG</span>;
    return <span className="badge badge-purple"><FileImage size={12} weight="bold" /> JPG</span>;
  };

  return (
    <div className="module-view">
      {/* Header */}
      <header className="module-header" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h2>Digital Prescription Management</h2>
          <p className="subtitle">
            Securely upload, organize, preview, and manage patient prescriptions in PDF, JPG, and PNG formats.
          </p>
        </div>
        <button
          className="btn-primary"
          onClick={() => setShowUploadModal(true)}
          style={{ flexShrink: 0 }}
        >
          <UploadSimple size={16} weight="bold" /> Upload Prescription
        </button>
      </header>

      {/* Summary KPIs */}
      <div className="grid-kpi">
        <div className="stat-card" style={{ '--stat-accent': 'var(--accent-cyan)' }}>
          <div className="stat-icon"><FileText size={44} weight="fill" /></div>
          <div className="stat-label">Total Prescriptions</div>
          <div className="stat-value">{summary.total_uploads}</div>
          <div className="stat-trend neutral">Encrypted private vault</div>
        </div>
        <div className="stat-card" style={{ '--stat-accent': 'var(--danger-red)' }}>
          <div className="stat-icon"><FilePdf size={44} weight="fill" /></div>
          <div className="stat-label">PDF Documents</div>
          <div className="stat-value">{summary.pdf_count}</div>
          <div className="stat-trend neutral">Validated PDF files</div>
        </div>
        <div className="stat-card" style={{ '--stat-accent': 'var(--accent-violet)' }}>
          <div className="stat-icon"><FileImage size={44} weight="fill" /></div>
          <div className="stat-label">Image Scans</div>
          <div className="stat-value">{summary.image_count}</div>
          <div className="stat-trend neutral">JPG &amp; PNG uploads</div>
        </div>
        <div className="stat-card" style={{ '--stat-accent': 'var(--success-green)' }}>
          <div className="stat-icon"><Users size={44} weight="fill" /></div>
          <div className="stat-label">Linked Patients</div>
          <div className="stat-value">{summary.patient_count}</div>
          <div className="stat-trend up">Patient-scoped records</div>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="glass-panel" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="input-icon-wrapper" style={{ flex: '1 1 260px' }}>
            <MagnifyingGlass size={16} />
            <input
              type="search"
              placeholder="Search by patient name, UHID, doctor name, or filename..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search prescriptions"
            />
          </div>

          <select
            value={filterPatient}
            onChange={(e) => setFilterPatient(e.target.value)}
            aria-label="Filter by patient"
            style={{ flex: '0 1 220px' }}
          >
            <option value="">All Patients</option>
            {patients.map(pt => (
              <option key={pt.id} value={pt.id}>
                {pt.name} ({pt.uhid})
              </option>
            ))}
          </select>

          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            aria-label="Filter by file type"
            style={{ flex: '0 1 150px' }}
          >
            <option value="ALL">All Formats</option>
            <option value="PDF">PDF Only</option>
            <option value="JPG">JPG Only</option>
            <option value="PNG">PNG Only</option>
          </select>

          <div className="pill-tabs">
            <button
              type="button"
              className={`pill-tab ${viewMode === 'cards' ? 'active' : ''}`}
              onClick={() => setViewMode('cards')}
            >
              Cards
            </button>
            <button
              type="button"
              className={`pill-tab ${viewMode === 'table' ? 'active' : ''}`}
              onClick={() => setViewMode('table')}
            >
              Table
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)' }}>
            <Funnel size={14} color="var(--accent-cyan)" />
            <span>Upload Date:</span>
          </div>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Upload date from"
            style={{ width: 'auto', padding: '7px 12px', fontSize: '13px' }}
          />
          <span style={{ color: 'var(--text-muted)' }}>to</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            aria-label="Upload date to"
            style={{ width: 'auto', padding: '7px 12px', fontSize: '13px' }}
          />
          {hasActiveFilters && (
            <button type="button" className="btn-ghost btn-sm" onClick={clearFilters}>
              <X size={13} /> Clear Filters
            </button>
          )}
        </div>
      </div>

      {/* Content Area */}
      {loading ? (
        <div className="grid-2">
          {Array.from({ length: 4 }).map((_, i) => <PrescriptionSkeleton key={i} />)}
        </div>
      ) : error ? (
        <div className="glass-panel">
          <div className="error-state">
            <div className="error-state-icon"><WarningCircle size={24} /></div>
            <h3>Could not load prescriptions</h3>
            <p>{error}</p>
            <button className="btn-secondary" onClick={loadPrescriptions}>Retry</button>
          </div>
        </div>
      ) : prescriptions.length === 0 ? (
        <div className="glass-panel">
          <div className="empty-state">
            <div className="empty-state-icon"><FileText size={30} /></div>
            <h3>{hasActiveFilters ? 'No matching prescriptions' : 'No digital prescriptions uploaded yet'}</h3>
            <p>
              {hasActiveFilters
                ? 'Try adjusting your search query or filters.'
                : 'Upload a patient prescription (PDF, JPG, or PNG) to store and manage it securely.'}
            </p>
            {hasActiveFilters ? (
              <button className="btn-secondary btn-sm" onClick={clearFilters}>Clear Filters</button>
            ) : (
              <button className="btn-primary btn-sm" onClick={() => setShowUploadModal(true)}>
                <UploadSimple size={14} /> Upload First Prescription
              </button>
            )}
          </div>
        </div>
      ) : viewMode === 'cards' ? (
        <div className="grid-2">
          {prescriptions.map((rx) => (
            <div key={rx.id} className="glass-panel card-interactive" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      {rx.patient_name}
                    </h3>
                    {rx.patient_uhid && (
                      <span style={{ fontSize: '11px', fontFamily: 'monospace', color: 'var(--accent-cyan)' }}>
                        {rx.patient_uhid}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                    Prescribed by <strong style={{ color: 'var(--text-primary)' }}>{rx.doctor_name}</strong>
                  </div>
                </div>
                {getFileBadge(rx.file_type)}
              </div>

              <div style={{
                padding: '10px 12px',
                borderRadius: '6px',
                background: 'rgba(0, 0, 0, 0.35)',
                border: '1px solid var(--panel-border)',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
              }}>
                {rx.file_type === 'PDF'
                  ? <FilePdf size={22} color="var(--danger-red)" weight="duotone" />
                  : <FileImage size={22} color="var(--accent-cyan)" weight="duotone" />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {rx.original_filename}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                    {formatBytes(rx.file_size)} • Uploaded {formatDateTime(rx.upload_date)}
                  </div>
                </div>
              </div>

              {rx.prescription_date && (
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                  Prescription Date: <strong style={{ color: 'var(--text-primary)' }}>{rx.prescription_date}</strong>
                </div>
              )}

              {rx.notes && (
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  {rx.notes}
                </div>
              )}

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: 'auto', paddingTop: '6px', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => handleOpenPreview(rx)}
                >
                  <Eye size={14} /> View
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => handleDownload(rx)}
                  disabled={downloadingId === rx.id}
                >
                  <DownloadSimple size={14} /> {downloadingId === rx.id ? 'Downloading...' : 'Download'}
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  title="Schedule medicine reminder from this prescription"
                  onClick={() => navigate(`/dashboard/reminders?patient_id=${encodeURIComponent(rx.patient_id)}&prescription_id=${encodeURIComponent(rx.id)}`)}
                >
                  <Alarm size={14} /> Set Reminder
                </button>
                <button
                  type="button"
                  className="btn-danger btn-sm"
                  style={{ marginLeft: 'auto' }}
                  onClick={() => setDeleteTarget(rx)}
                >
                  <Trash size={14} /> Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="table-wrapper">
          <table>
            <thead>
              <tr>
                <th>Patient</th>
                <th>Doctor</th>
                <th>Prescription File</th>
                <th>Format</th>
                <th>Upload Date</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {prescriptions.map((rx) => (
                <tr key={rx.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{rx.patient_name}</div>
                    {rx.patient_uhid && <div style={{ fontSize: '11px', color: 'var(--accent-cyan)', fontFamily: 'monospace' }}>{rx.patient_uhid}</div>}
                  </td>
                  <td>{rx.doctor_name}</td>
                  <td>
                    <div style={{ maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {rx.original_filename}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{formatBytes(rx.file_size)}</div>
                  </td>
                  <td>{getFileBadge(rx.file_type)}</td>
                  <td style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{formatDateTime(rx.upload_date)}</td>
                  <td>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button type="button" className="btn-icon" title="View Prescription" onClick={() => handleOpenPreview(rx)}>
                        <Eye size={15} />
                      </button>
                      <button type="button" className="btn-icon" title="Download Prescription" onClick={() => handleDownload(rx)} disabled={downloadingId === rx.id}>
                        <DownloadSimple size={15} />
                      </button>
                      <button type="button" className="btn-icon" title="Delete Prescription" style={{ color: 'var(--danger-red)' }} onClick={() => setDeleteTarget(rx)}>
                        <Trash size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Upload Prescription Modal */}
      {showUploadModal && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) { setShowUploadModal(false); resetUploadModal(); } }}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="rx-upload-title" style={{ maxWidth: '620px' }}>
            <div className="modal-header">
              <h3 className="modal-title" id="rx-upload-title">Upload Digital Prescription</h3>
              <button className="modal-close" onClick={() => { setShowUploadModal(false); resetUploadModal(); }} aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Patient selection */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label htmlFor="rx-patient">Associated Patient <span className="required">*</span></label>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    style={{ padding: '2px 8px', fontSize: '11px' }}
                    onClick={() => setShowQuickPatient(v => !v)}
                  >
                    <Plus size={12} /> {showQuickPatient ? 'Select Existing' : 'Quick Register Patient'}
                  </button>
                </div>

                {!showQuickPatient ? (
                  <>
                    <select
                      id="rx-patient"
                      className={formErrors.patient_id ? 'error' : ''}
                      value={uploadForm.patient_id}
                      onChange={(e) => {
                        setUploadForm(prev => ({ ...prev, patient_id: e.target.value }));
                        setFormErrors(prev => ({ ...prev, patient_id: undefined }));
                      }}
                    >
                      <option value="">-- Select Patient --</option>
                      {patients.map(pt => (
                        <option key={pt.id} value={pt.id}>
                          {pt.name} ({pt.uhid}) — {pt.village}
                        </option>
                      ))}
                    </select>
                    {formErrors.patient_id && <div className="field-error">{formErrors.patient_id}</div>}
                  </>
                ) : (
                  <div style={{ padding: '12px', borderRadius: '8px', border: '1px solid var(--panel-border)', background: 'rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--accent-cyan)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <User size={14} /> Quick Patient Registration
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                      <input
                        type="text"
                        placeholder="Full Name *"
                        value={quickPatient.name}
                        onChange={(e) => setQuickPatient(p => ({ ...p, name: e.target.value }))}
                      />
                      <input
                        type="text"
                        placeholder="Village / Ward *"
                        value={quickPatient.village}
                        onChange={(e) => setQuickPatient(p => ({ ...p, village: e.target.value }))}
                      />
                      <input
                        type="number"
                        placeholder="Age"
                        min="0"
                        max="120"
                        value={quickPatient.age}
                        onChange={(e) => setQuickPatient(p => ({ ...p, age: e.target.value }))}
                      />
                      <select
                        value={quickPatient.gender}
                        onChange={(e) => setQuickPatient(p => ({ ...p, gender: e.target.value }))}
                      >
                        <option value="MALE">Male</option>
                        <option value="FEMALE">Female</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={handleCreateQuickPatient}
                      disabled={creatingPatient}
                    >
                      {creatingPatient ? 'Saving Patient...' : 'Save & Select Patient'}
                    </button>
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="rx-doctor">Doctor Name <span className="required">*</span></label>
                  <input
                    id="rx-doctor"
                    type="text"
                    placeholder="e.g. Dr. Meenakshi (MD)"
                    className={formErrors.doctor_name ? 'error' : ''}
                    value={uploadForm.doctor_name}
                    onChange={(e) => {
                      setUploadForm(prev => ({ ...prev, doctor_name: e.target.value }));
                      setFormErrors(prev => ({ ...prev, doctor_name: undefined }));
                    }}
                  />
                  {formErrors.doctor_name && <div className="field-error">{formErrors.doctor_name}</div>}
                </div>

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="rx-date">Prescription Date</label>
                  <input
                    id="rx-date"
                    type="date"
                    value={uploadForm.prescription_date}
                    onChange={(e) => setUploadForm(prev => ({ ...prev, prescription_date: e.target.value }))}
                  />
                </div>
              </div>

              {/* Dropzone */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Prescription File (PDF, JPG, PNG • Max 10 MB) <span className="required">*</span></label>
                <label
                  className={`upload-zone ${dragActive ? 'dragover' : ''}`}
                  style={{ padding: '26px 20px', display: 'block' }}
                  onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                      handleFilePick(e.dataTransfer.files[0]);
                    }
                  }}
                >
                  <UploadSimple size={28} weight="duotone" style={{ marginBottom: '8px' }} />
                  <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {selectedFile ? selectedFile.name : 'Drag & drop prescription here or click to browse'}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                    {selectedFile
                      ? `${formatBytes(selectedFile.size)} • Ready to upload`
                      : 'Accepted formats: .pdf, .jpg, .jpeg, .png'}
                  </div>
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                    style={{ display: 'none' }}
                    onChange={(e) => handleFilePick(e.target.files?.[0])}
                  />
                </label>
                {selectedFile && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--success-green)', fontSize: '12px', marginTop: '4px' }}>
                    <CheckCircle size={14} weight="fill" /> File validated: {selectedFile.name}
                  </div>
                )}
                {formErrors.file && <div className="field-error">{formErrors.file}</div>}
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="rx-notes">Clinical Notes (Optional)</label>
                <textarea
                  id="rx-notes"
                  rows={2}
                  placeholder="Diagnosis summary, pharmacy instructions, follow-up notes..."
                  value={uploadForm.notes}
                  onChange={(e) => setUploadForm(prev => ({ ...prev, notes: e.target.value }))}
                />
              </div>

              <div className="modal-footer" style={{ marginTop: '8px' }}>
                <button type="button" className="btn-secondary" onClick={() => { setShowUploadModal(false); resetUploadModal(); }}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={uploading}>
                  {uploading ? 'Uploading...' : 'Upload & Save Prescription'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Authenticated Preview Modal */}
      {previewItem && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) handleClosePreview(); }}>
          <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: '860px' }}>
            <div className="modal-header">
              <div>
                <h3 className="modal-title" style={{ marginBottom: '4px' }}>{previewItem.original_filename}</h3>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                  Patient: <strong style={{ color: '#fff' }}>{previewItem.patient_name}</strong> • Doctor: <strong style={{ color: '#fff' }}>{previewItem.doctor_name}</strong>
                </div>
              </div>
              <button className="modal-close" onClick={handleClosePreview} aria-label="Close preview">
                <X size={16} />
              </button>
            </div>

            <div style={{ minHeight: '300px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.45)', borderRadius: '8px', padding: '12px' }}>
              {previewLoading ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', color: 'var(--accent-cyan)' }}>
                  <Spinner size={28} className="spin" />
                  <span style={{ fontSize: '13px' }}>Loading encrypted prescription...</span>
                </div>
              ) : previewError ? (
                <div className="error-state" style={{ padding: '20px' }}>
                  <WarningCircle size={28} color="var(--danger-red)" />
                  <p>{previewError}</p>
                </div>
              ) : previewUrl ? (
                previewItem.file_type === 'PDF' ? (
                  <iframe
                    src={previewUrl}
                    title={previewItem.original_filename}
                    style={{ width: '100%', height: '62vh', border: 'none', borderRadius: '6px', background: '#fff' }}
                  />
                ) : (
                  <img
                    src={previewUrl}
                    alt={previewItem.original_filename}
                    style={{ maxWidth: '100%', maxHeight: '62vh', objectFit: 'contain', borderRadius: '6px' }}
                  />
                )
              ) : null}
            </div>

            <div className="modal-footer" style={{ marginTop: '16px' }}>
              <button type="button" className="btn-secondary" onClick={() => handleDownload(previewItem)}>
                <DownloadSimple size={15} /> Download File
              </button>
              <button type="button" className="btn-primary" onClick={handleClosePreview}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !deleting) setDeleteTarget(null); }}>
          <div className="modal confirm-dialog" role="dialog" aria-modal="true">
            <div className="confirm-icon">
              <Trash size={26} />
            </div>
            <h3 style={{ fontFamily: 'var(--font-heading)', marginBottom: '8px', color: '#fff' }}>
              Delete Prescription?
            </h3>
            <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '20px' }}>
              Are you sure you want to permanently remove <strong>{deleteTarget.original_filename}</strong> for{' '}
              <strong>{deleteTarget.patient_name}</strong>? This action cannot be undone.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px' }}>
              <button type="button" className="btn-secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancel
              </button>
              <button type="button" className="btn-danger" onClick={handleConfirmDelete} disabled={deleting}>
                {deleting ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
