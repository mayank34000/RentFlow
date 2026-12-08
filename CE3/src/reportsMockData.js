// Temporary preview data for the Admin Reports UI.
// Replace this provider with the reports API integration when backend endpoints are available.
const MOCK_REPORTS = [
  {
    _id: 'report-preview-1042',
    reporter: { name: 'Aarav Mehta', email: 'aarav.mehta@example.com' },
    reason: 'Repeated abusive messages during the rental conversation.',
    bookingId: '66b1a2209f12a800142d3801',
    conversationId: '66b1a1d89f12a800142d37f9',
    createdAt: '2026-12-06T10:42:00.000Z',
    status: 'open'
  },
  {
    _id: 'report-preview-1041',
    reporter: { name: 'Isha Kapoor', email: 'isha.kapoor@example.com' },
    reason: 'The other participant shared suspicious payment instructions.',
    bookingId: '66af8cc79f12a800142d36a0',
    conversationId: '66af8c9c9f12a800142d3698',
    createdAt: '2026-12-05T15:18:00.000Z',
    status: 'open'
  },
  {
    _id: 'report-preview-1038',
    reporter: { name: 'Kabir Shah', email: 'kabir.shah@example.com' },
    reason: 'Conversation included repeated unwanted contact after the booking ended.',
    bookingId: '66a9429c9f12a800142d2dc4',
    conversationId: '66a942789f12a800142d2dbc',
    createdAt: '2026-12-02T08:35:00.000Z',
    status: 'resolved',
    reviewedBy: { name: 'RentFlow Admin' },
    resolvedAt: '2026-12-03T11:20:00.000Z'
  },
  {
    _id: 'report-preview-1032',
    reporter: { name: 'Mira Nair', email: 'mira.nair@example.com' },
    reason: 'Reported a request to take the rental transaction off platform.',
    bookingId: '66a35c419f12a800142d28b7',
    conversationId: '66a35c1a9f12a800142d28af',
    createdAt: '2026-11-28T17:05:00.000Z',
    status: 'resolved',
    reviewedBy: { name: 'RentFlow Admin' },
    resolvedAt: '2026-11-29T09:12:00.000Z'
  }
];

export async function loadReportsPreview() {
  return MOCK_REPORTS.map((report) => ({ ...report, reporter: { ...report.reporter } }));
}
