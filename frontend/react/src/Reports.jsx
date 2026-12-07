import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { getAuthUser } from './services/api';
import { adminApiErrorMessage } from './adminApiMessages';
import { useTheme } from './useNavbarBehavior';
import { AdminNavbar } from './AdminDashboard';
import { loadReportsPreview } from './reportsMockData';
import './styles/reports.css';

const REPORT_TABS = [
  { key: 'open', label: 'Open Reports' },
  { key: 'resolved', label: 'Resolved Reports' }
];

function storedSessionUser() {
  try {
    return getAuthUser() || JSON.parse(localStorage.getItem('user')) || null;
  } catch {
    return null;
  }
}

function formatDate(date) {
  if (!date) return '—';
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return '—';
  return value.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function reportId(report) {
  return report?._id || report?.id || '—';
}

function StatusBadge({ status }) {
  const normalizedStatus = status === 'resolved' ? 'resolved' : 'open';
  return <span className={`reports-status reports-status-${normalizedStatus}`}>{normalizedStatus}</span>;
}

function SummaryCard({ label, value, tone, icon }) {
  return (
    <article className={`reports-summary-card reports-summary-${tone}`}>
      <span className="reports-summary-icon" aria-hidden="true">{icon}</span>
      <div>
        <span className="reports-summary-label">{label}</span>
        <strong className="reports-summary-value">{value}</strong>
      </div>
    </article>
  );
}

function ReportDetailsModal({ report, onClose }) {
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  if (!report) return null;

  return (
    <div
      className="reports-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="reports-modal" role="dialog" aria-modal="true" aria-labelledby="reports-modal-title">
        <button className="reports-modal-close" type="button" aria-label="Close report details" onClick={onClose}>×</button>
        <div className="reports-modal-heading">
          <span className="reports-eyebrow">Report details</span>
          <h2 id="reports-modal-title">Conversation report</h2>
        </div>
        <dl className="reports-detail-list">
          <div><dt>Reporter</dt><dd>{report.reporter?.name || 'Unknown reporter'}{report.reporter?.email && <small>{report.reporter.email}</small>}</dd></div>
          <div><dt>Reason</dt><dd className="reports-detail-reason">{report.reason || 'No reason provided.'}</dd></div>
          <div><dt>Booking ID</dt><dd className="reports-mono">{report.bookingId || report.booking?._id || '—'}</dd></div>
          <div><dt>Conversation ID</dt><dd className="reports-mono">{report.conversationId || report.conversation?._id || '—'}</dd></div>
          <div><dt>Submitted</dt><dd>{formatDate(report.createdAt)}</dd></div>
          <div><dt>Status</dt><dd><StatusBadge status={report.status} /></dd></div>
          {report.status === 'resolved' && (
            <>
              <div><dt>Reviewed by</dt><dd>{report.reviewedBy?.name || 'Admin'}</dd></div>
              <div><dt>Resolved</dt><dd>{formatDate(report.resolvedAt)}</dd></div>
            </>
          )}
        </dl>
        <div className="reports-modal-footer">
          <button className="reports-button reports-button-secondary" type="button" onClick={onClose}>Close</button>
        </div>
      </section>
    </div>
  );
}

export default function Reports() {
  useTheme();
  const [reports, setReports] = useState([]);
  const [activeTab, setActiveTab] = useState('open');
  const [selectedReport, setSelectedReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const sessionUser = storedSessionUser();

  const loadReports = async ({ showSpinner = true } = {}) => {
    if (showSpinner) setLoading(true);
    setRefreshing(true);
    setError(null);

    try {
      // Temporary local preview provider. Replace this call with the admin reports API
      // once its endpoint and response contract are available.
      const previewReports = await loadReportsPreview();
      setReports(Array.isArray(previewReports) ? previewReports : []);
    } catch (err) {
      setError(adminApiErrorMessage(err, 'load reports'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (sessionUser?.role === 'admin') loadReports();
  }, []);

  const reportCounts = useMemo(() => ({
    total: reports.length,
    open: reports.filter((report) => report.status === 'open').length,
    resolved: reports.filter((report) => report.status === 'resolved').length
  }), [reports]);

  const visibleReports = useMemo(
    () => reports.filter((report) => report.status === activeTab),
    [reports, activeTab]
  );

  if (sessionUser?.role !== 'admin') {
    return <Navigate to="/give-feedback" replace />;
  }

  return (
    <div className="ad-page reports-admin-page">
      <AdminNavbar activePage="reports" />
      <main className="ad-container reports-admin-container">
        <header className="reports-page-header">
          <div>
            <span className="reports-eyebrow">Admin workspace</span>
            <h1>Chat <span>Reports</span></h1>
            <p>Review reports submitted about chat conversations.</p>
          </div>
          <button
            className="ad-refresh reports-refresh"
            type="button"
            onClick={() => loadReports({ showSpinner: false })}
            disabled={refreshing}
          >
            <span aria-hidden="true" className={refreshing ? 'reports-refresh-icon is-spinning' : 'reports-refresh-icon'}>↻</span>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </header>

        <div className="reports-preview-notice" role="note">
          Preview data only. Reports API integration is pending.
        </div>

        <section className="reports-summary-grid" aria-label="Report summary">
          <SummaryCard label="Total Reports" value={reportCounts.total} tone="total" icon="▤" />
          <SummaryCard label="Open Reports" value={reportCounts.open} tone="open" icon="◷" />
          <SummaryCard label="Resolved Reports" value={reportCounts.resolved} tone="resolved" icon="✓" />
        </section>

        {error && (
          <div className="reports-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => loadReports()} disabled={refreshing}>Retry</button>
          </div>
        )}

        <section className="reports-table-card" aria-labelledby="reports-list-title">
          <div className="reports-table-card-heading">
            <div>
              <h2 id="reports-list-title">Report queue</h2>
              <p>Open and resolved chat reports</p>
            </div>
            <div className="reports-tabs" role="tablist" aria-label="Report status">
              {REPORT_TABS.map(({ key, label }) => (
                <button
                  key={key}
                  id={`reports-tab-${key}`}
                  className={`reports-tab${activeTab === key ? ' is-active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === key}
                  aria-controls="reports-table-panel"
                  onClick={() => setActiveTab(key)}
                >
                  {label}<span>{reportCounts[key]}</span>
                </button>
              ))}
            </div>
          </div>

          <div id="reports-table-panel" className="reports-table-scroll" role="tabpanel" aria-labelledby={`reports-tab-${activeTab}`}>
            <table className="reports-table">
              <thead>
                <tr>
                  <th>Reporter</th>
                  <th>Reason</th>
                  <th>Booking ID</th>
                  <th>Conversation ID</th>
                  <th>Submitted</th>
                  <th>Status</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan="7" className="reports-table-state" role="status">Loading reports…</td></tr>
                ) : error ? (
                  <tr><td colSpan="7" className="reports-table-state">Reports could not be loaded.</td></tr>
                ) : visibleReports.length === 0 ? (
                  <tr><td colSpan="7" className="reports-table-state">No {activeTab} reports.</td></tr>
                ) : visibleReports.map((report) => (
                  <tr key={reportId(report)}>
                    <td>
                      <div className="reports-reporter">
                        <span className="reports-avatar" aria-hidden="true">{(report.reporter?.name || '?').trim().charAt(0).toUpperCase()}</span>
                        <span><strong>{report.reporter?.name || 'Unknown reporter'}</strong><small>{report.reporter?.email || 'Email unavailable'}</small></span>
                      </div>
                    </td>
                    <td className="reports-reason" title={report.reason || ''}>{report.reason || 'No reason provided'}</td>
                    <td className="reports-mono">{report.bookingId || report.booking?._id || '—'}</td>
                    <td className="reports-mono">{report.conversationId || report.conversation?._id || '—'}</td>
                    <td className="reports-date">{formatDate(report.createdAt)}</td>
                    <td><StatusBadge status={report.status} /></td>
                    <td><button className="reports-view-button" type="button" onClick={() => setSelectedReport(report)}>View details</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <footer className="reports-table-footer">
            Showing {loading ? '—' : visibleReports.length} {activeTab} {visibleReports.length === 1 ? 'report' : 'reports'}
          </footer>
        </section>
      </main>

      <ReportDetailsModal report={selectedReport} onClose={() => setSelectedReport(null)} />
    </div>
  );
}
