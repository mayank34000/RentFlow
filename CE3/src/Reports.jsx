import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { API_URL, apiRequest, getAuthUser } from './services/api';
import { adminApiErrorMessage } from './adminApiMessages';
import { useTheme } from './useNavbarBehavior';
import { AdminNavbar } from './AdminDashboard';
import './styles/reports.css';

const REPORT_TABS = [
  { key: 'open', label: 'Open Reports' },
  { key: 'resolved', label: 'Resolved Reports' }
];
const PAGE_SIZE = 20;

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

function referenceId(reference) {
  if (!reference) return '—';
  if (typeof reference === 'string') return reference;
  return reference._id || reference.id || '—';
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

function ReportDetailsModal({ details, onClose, onRetry, onResolve, resolving, resolveError }) {
  useEffect(() => {
    if (!details) return undefined;
    const handleKeyDown = event => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [details, onClose]);

  if (!details) return null;

  const report = details.data?.report;
  const conversation = details.data?.conversation;
  const booking = details.data?.booking;
  const participants = Array.isArray(conversation?.participants) ? conversation.participants : [];
  const messages = Array.isArray(conversation?.messages) ? [...conversation.messages] : [];
  messages.sort((first, second) => new Date(first.createdAt || 0) - new Date(second.createdAt || 0));

  return (
    <div
      className="reports-modal-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="reports-modal" role="dialog" aria-modal="true" aria-labelledby="reports-modal-title">
        <button className="reports-modal-close" type="button" aria-label="Close report details" onClick={onClose}>×</button>
        <div className="reports-modal-heading">
          <span className="reports-eyebrow">Report details</span>
          <h2 id="reports-modal-title">Conversation report</h2>
        </div>

        {details.loading ? (
          <div className="reports-detail-state" role="status">Loading report details…</div>
        ) : details.error ? (
          <div className="reports-detail-state reports-detail-error" role="alert">
            <span>{details.error}</span>
            <button className="reports-button reports-button-secondary" type="button" onClick={onRetry}>Retry</button>
          </div>
        ) : report ? (
          <>
            <dl className="reports-detail-list">
              <div><dt>Reporter</dt><dd>{report.reporter?.name || 'Unknown reporter'}{report.reporter?.email && <small>{report.reporter.email}</small>}</dd></div>
              <div><dt>Reason</dt><dd className="reports-detail-reason">{report.reason || 'No reason provided.'}</dd></div>
              <div><dt>Booking ID</dt><dd className="reports-mono">{referenceId(booking?._id || report.booking)}</dd></div>
              <div><dt>Conversation ID</dt><dd className="reports-mono">{referenceId(conversation?._id || report.conversation)}</dd></div>
              <div><dt>Submitted</dt><dd>{formatDate(report.createdAt)}</dd></div>
              <div><dt>Status</dt><dd><StatusBadge status={report.status} /></dd></div>
              {report.status === 'resolved' && (
                <>
                  <div><dt>Reviewed by</dt><dd>{report.reviewedBy?.name || 'Admin'}{report.reviewedBy?.email && <small>{report.reviewedBy.email}</small>}</dd></div>
                  <div><dt>Resolved</dt><dd>{formatDate(report.resolvedAt)}</dd></div>
                </>
              )}
            </dl>

            <section className="reports-detail-section" aria-labelledby="reports-booking-title">
              <h3 id="reports-booking-title">Booking context</h3>
              {booking ? (
                <dl className="reports-context-list">
                  <div><dt>Status</dt><dd>{booking.status || 'Unavailable'}</dd></div>
                  <div><dt>Rental dates</dt><dd>{formatDate(booking.startDate)} – {formatDate(booking.endDate)}</dd></div>
                  <div><dt>Listing</dt><dd>{booking.listing?.title || (booking.listing?._id ? 'Listing details unavailable' : 'Listing unavailable')}{booking.listing?.category && <small>{booking.listing.category}</small>}</dd></div>
                </dl>
              ) : (
                <p className="reports-context-empty">Booking details are unavailable.</p>
              )}
            </section>

            <section className="reports-detail-section" aria-labelledby="reports-conversation-title">
              <h3 id="reports-conversation-title">Conversation context</h3>
              {conversation ? (
                <>
                  <div className="reports-participants">
                    <strong>Participants</strong>
                    {participants.length ? participants.map((participant, index) => (
                      <span key={participant._id || `participant-${index}`}>
                        {participant.name || 'Unknown participant'}{participant.email ? ` · ${participant.email}` : ''}
                      </span>
                    )) : <span>Participant details unavailable.</span>}
                  </div>
                  <div className="reports-messages-heading">
                    <strong>Recent messages</strong>
                    <span>{messages.length}</span>
                  </div>
                  {messages.length ? (
                    <ol className="reports-messages">
                      {messages.map((message, index) => (
                        <li key={message._id || `${message.createdAt || 'message'}-${index}`}>
                          <div className="reports-message-meta">
                            <strong>{message.sender?.name || 'Unknown participant'}</strong>
                            <time dateTime={message.createdAt || undefined}>{formatDate(message.createdAt)}</time>
                          </div>
                          <p>{message.text || 'Message unavailable.'}</p>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="reports-context-empty">No messages are available for this conversation.</p>
                  )}
                </>
              ) : (
                <p className="reports-context-empty">Conversation details are unavailable.</p>
              )}
            </section>

            {resolveError && <div className="reports-resolve-error" role="alert">{resolveError}</div>}
            <div className="reports-modal-footer">
              {report.status === 'open' && (
                <button
                  className="reports-button reports-button-resolve"
                  type="button"
                  onClick={() => onResolve(report._id)}
                  disabled={resolving}
                >
                  {resolving ? 'Resolving…' : 'Resolve report'}
                </button>
              )}
              <button className="reports-button reports-button-secondary" type="button" onClick={onClose}>Close</button>
            </div>
          </>
        ) : (
          <div className="reports-detail-state" role="status">Report details are unavailable.</div>
        )}
      </section>
    </div>
  );
}

export default function Reports() {
  useTheme();
  const sessionUser = storedSessionUser();
  const [reports, setReports] = useState([]);
  const [activeTab, setActiveTab] = useState('open');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 0 });
  const [counts, setCounts] = useState({ open: 0, resolved: 0 });
  const [selectedReportId, setSelectedReportId] = useState(null);
  const [details, setDetails] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState(null);
  const [socketError, setSocketError] = useState(null);
  const [resolveError, setResolveError] = useState(null);
  const [resolvingReportId, setResolvingReportId] = useState(null);

  const listRequestSequence = useRef(0);
  const detailRequestSequence = useRef(0);
  const seenNotificationIds = useRef(new Set());
  const loadReportsRef = useRef(null);
  const loadDetailsRef = useRef(null);

  const loadReports = useCallback(async ({ showSpinner = true } = {}) => {
    const requestSequence = ++listRequestSequence.current;
    if (showSpinner) setLoading(true);
    setRefreshing(true);
    setListError(null);

    const query = new URLSearchParams({
      status: activeTab,
      page: String(page),
      limit: String(PAGE_SIZE)
    });

    try {
      const { data } = await apiRequest(`/api/admin/reports?${query.toString()}`);
      if (requestSequence !== listRequestSequence.current) return;

      const serverPagination = data?.pagination || { page, limit: PAGE_SIZE, total: 0, totalPages: 0 };
      const totalPages = Number(serverPagination.totalPages) || 0;
      if ((totalPages > 0 && page > totalPages) || (totalPages === 0 && page > 1)) {
        setPage(Math.max(1, totalPages));
        return;
      }

      setReports(Array.isArray(data?.reports) ? data.reports : []);
      setPagination(serverPagination);
      setCounts({
        open: Number(data?.counts?.open) || 0,
        resolved: Number(data?.counts?.resolved) || 0
      });
    } catch (error) {
      if (requestSequence === listRequestSequence.current && error?.name !== 'AbortError') {
        setListError(adminApiErrorMessage(error, 'load reports'));
      }
    } finally {
      if (requestSequence === listRequestSequence.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [activeTab, page]);

  loadReportsRef.current = loadReports;

  const loadReportDetails = useCallback(async reportId => {
    const requestSequence = ++detailRequestSequence.current;
    setSelectedReportId(reportId);
    setResolveError(null);
    setDetails({ id: reportId, loading: true, data: null, error: null });

    try {
      const { data } = await apiRequest(`/api/admin/reports/${encodeURIComponent(reportId)}`);
      if (requestSequence === detailRequestSequence.current) {
        setDetails({ id: reportId, loading: false, data, error: null });
      }
    } catch (error) {
      if (requestSequence === detailRequestSequence.current && error?.name !== 'AbortError') {
        setDetails({ id: reportId, loading: false, data: null, error: adminApiErrorMessage(error, 'load report details') });
      }
    }
  }, []);

  loadDetailsRef.current = loadReportDetails;

  useEffect(() => {
    if (sessionUser?.role === 'admin') loadReports();
    return () => {
      listRequestSequence.current += 1;
    };
  }, [sessionUser?.role, loadReports]);

  useEffect(() => {
    if (sessionUser?.role !== 'admin') return undefined;
    const token = localStorage.getItem('token');
    if (!token) {
      setSocketError('Sign in again to receive live report notifications.');
      return undefined;
    }

    let active = true;
    const socket = io(API_URL || window.location.origin, { auth: { token } });
    let hasConnectedOnce = socket.connected;

    const subscribeToReports = (refreshAfterJoin = false) => {
      if (!active) return;
      setSocketError(null);
      socket.timeout(5000).emit('join_admin_reports', {}, (error, response) => {
        if (!active) return;
        if (error || !response?.success) {
          setSocketError(response?.message || 'Could not subscribe to live report notifications.');
          return;
        }
        setSocketError(null);
        if (refreshAfterJoin) {
          loadReportsRef.current?.({ showSpinner: false });
        }
      });
    };

    const handleConnect = () => {
      const refreshAfterJoin = hasConnectedOnce;
      hasConnectedOnce = true;
      subscribeToReports(refreshAfterJoin);
    };

    const handleConnectError = error => {
      if (active) setSocketError(adminApiErrorMessage(error, 'connect to live report notifications'));
    };
    const handleDisconnect = () => {
      if (active) setSocketError('Live report notifications disconnected. Reconnecting…');
    };
    const handleReportCreated = notification => {
      if (!active || notification?.status !== 'open' || !notification?.reportId) return;
      if (seenNotificationIds.current.has(notification.reportId)) return;
      seenNotificationIds.current.add(notification.reportId);
      if (seenNotificationIds.current.size > 200) {
        const oldestId = seenNotificationIds.current.values().next().value;
        seenNotificationIds.current.delete(oldestId);
      }
      loadReportsRef.current?.({ showSpinner: false });
    };

    socket.on('connect', handleConnect);
    socket.on('connect_error', handleConnectError);
    socket.on('disconnect', handleDisconnect);
    socket.on('chat_report_created', handleReportCreated);
    if (socket.connected) subscribeToReports();

    return () => {
      active = false;
      socket.off('connect', handleConnect);
      socket.off('connect_error', handleConnectError);
      socket.off('disconnect', handleDisconnect);
      socket.off('chat_report_created', handleReportCreated);
      socket.disconnect();
    };
  }, [sessionUser?.role]);

  const reportCounts = useMemo(() => ({
    total: counts.open + counts.resolved,
    open: counts.open,
    resolved: counts.resolved
  }), [counts]);

  const closeDetails = () => {
    detailRequestSequence.current += 1;
    setSelectedReportId(null);
    setDetails(null);
    setResolveError(null);
  };

  const resolveReport = async reportId => {
    if (!reportId || resolvingReportId) return;
    const requestSequence = detailRequestSequence.current;
    setResolvingReportId(reportId);
    setResolveError(null);

    try {
      const { data } = await apiRequest(`/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, { method: 'PATCH' });
      if (detailRequestSequence.current === requestSequence) {
        setDetails(current => current?.id === reportId
          ? { ...current, data: { ...current.data, report: data.report } }
          : current);
      }
      await loadReportsRef.current?.({ showSpinner: false });
    } catch (error) {
      if (error?.status === 409) {
        if (detailRequestSequence.current === requestSequence) {
          const detailReload = loadDetailsRef.current?.(reportId);
          const reloadSequence = detailRequestSequence.current;
          await detailReload;
          if (detailRequestSequence.current === reloadSequence) {
            setResolveError('This report was resolved by another admin. Its details and the report queue were refreshed.');
          }
        }
        await loadReportsRef.current?.({ showSpinner: false });
      } else {
        if (detailRequestSequence.current === requestSequence) {
          setResolveError(adminApiErrorMessage(error, 'resolve report'));
        }
      }
    } finally {
      setResolvingReportId(current => current === reportId ? null : current);
    }
  };

  const changeTab = tab => {
    if (tab === activeTab) return;
    setActiveTab(tab);
    setPage(1);
  };

  if (sessionUser?.role !== 'admin') {
    return <Navigate to="/give-feedback" replace />;
  }

  const totalPages = Number(pagination.totalPages) || 0;
  const currentPage = totalPages === 0 ? 0 : Number(pagination.page) || page;
  const firstVisible = reports.length ? ((Number(pagination.page) - 1) * Number(pagination.limit)) + 1 : 0;
  const lastVisible = reports.length ? firstVisible + reports.length - 1 : 0;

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

        {socketError && <div className="reports-socket-status" role="status">{socketError}</div>}

        <section className="reports-summary-grid" aria-label="Report summary">
          <SummaryCard label="Total Reports" value={reportCounts.total} tone="total" icon="▤" />
          <SummaryCard label="Open Reports" value={reportCounts.open} tone="open" icon="◷" />
          <SummaryCard label="Resolved Reports" value={reportCounts.resolved} tone="resolved" icon="✓" />
        </section>

        {listError && (
          <div className="reports-error" role="alert">
            <span>{listError}</span>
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
                  onClick={() => changeTab(key)}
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
                ) : listError ? (
                  <tr><td colSpan="7" className="reports-table-state">Reports could not be loaded.</td></tr>
                ) : reports.length === 0 ? (
                  <tr><td colSpan="7" className="reports-table-state">No {activeTab} reports.</td></tr>
                ) : reports.map(report => (
                  <tr key={report._id}>
                    <td>
                      <div className="reports-reporter">
                        <span className="reports-avatar" aria-hidden="true">{(report.reporter?.name || '?').trim().charAt(0).toUpperCase()}</span>
                        <span><strong>{report.reporter?.name || 'Unknown reporter'}</strong><small>{report.reporter?.email || 'Email unavailable'}</small></span>
                      </div>
                    </td>
                    <td className="reports-reason" title={report.reason || ''}>{report.reason || 'No reason provided'}</td>
                    <td className="reports-mono">{referenceId(report.booking)}</td>
                    <td className="reports-mono">{referenceId(report.conversation)}</td>
                    <td className="reports-date">{formatDate(report.createdAt)}</td>
                    <td><StatusBadge status={report.status} /></td>
                    <td><button className="reports-view-button" type="button" onClick={() => loadReportDetails(report._id)}>View details</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <footer className="reports-table-footer">
            <span>Showing {firstVisible}–{lastVisible} of {Number(pagination.total) || 0} {activeTab} reports</span>
            <nav className="reports-pagination" aria-label="Report pages">
              <button
                className="reports-pagination-button"
                type="button"
                onClick={() => setPage(currentPage - 1)}
                disabled={loading || totalPages === 0 || currentPage <= 1}
                aria-label="Previous report page"
              >Previous</button>
              <span aria-live="polite">Page {currentPage} of {totalPages}</span>
              <button
                className="reports-pagination-button"
                type="button"
                onClick={() => setPage(currentPage + 1)}
                disabled={loading || totalPages === 0 || currentPage >= totalPages}
                aria-label="Next report page"
              >Next</button>
            </nav>
          </footer>
        </section>
      </main>

      <ReportDetailsModal
        details={details}
        onClose={closeDetails}
        onRetry={() => selectedReportId && loadReportDetails(selectedReportId)}
        onResolve={resolveReport}
        resolving={Boolean(resolvingReportId && resolvingReportId === details?.id)}
        resolveError={resolveError}
      />
    </div>
  );
}
