# Booking chat regression check

## Automated check

With a local MongoDB server running and the backend dependencies installed, run the following from the repository root.

```sh
npm --prefix backend run test:chat
```

The test starts a loopback HTTP and Socket.IO server. It creates a uniquely named MongoDB database for each run and removes it afterward. Set `CHAT_TEST_MONGO_URI` if your test MongoDB server uses a different address. The test covers both booking participants, repeat opening, message IDs across both transports, retrying a saved reply, switching rooms, joining again after a disconnect, and persisted history.

## Browser check

Use the running app with two separate browser profiles, one signed in as the renter and the other as the lender. Use two eligible bookings between these accounts with different item titles. In the steps below, Camera and Tripod stand for those items.

1. In the renter's Booking History, choose **Message lender** on Camera. In the lender's **Lending** tab, choose **Message renter** on Camera. Compare the conversation IDs in both URLs. Reopen from either card and confirm the ID stays the same.
2. Open Tripod from its booking card, then return to Camera. Confirm the two sidebar rows show the correct titles and rental dates.
3. With the renter on Camera in `/chat`, open Camera in the lender's **Profile → Messages**. Send “Camera ready?” from the renter and reply “Ready” from the lender. Each screen should show both messages once before refreshing.
4. With network throttling enabled on the renter's page, switch Camera → Tripod → Camera → Tripod quickly. Send another Camera reply from the lender. Tripod should stay open with its own history, and Camera's preview and unread badge should update.
5. Disconnect the renter's network, then reconnect while Tripod is selected. Send “Tripod pickup” after the room reconnects. Open Tripod as the lender and confirm one copy. Refresh both inboxes, reopen each thread, and verify that each message still belongs to its booking.
