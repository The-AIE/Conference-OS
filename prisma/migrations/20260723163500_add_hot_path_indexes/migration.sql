-- #449 / B29: additive indexes for 10k-scale hot paths.
-- Production still ships schema via guarded db-push (DEPLOYMENT.md) until #89;
-- this migration keeps clean-replay CI and nonprod migrate deploy in sync.

-- Registration: segment filters (event + ticket class + status), email lookup,
-- and check-in lists. qrCode remains unique (O(1) door scan).
CREATE INDEX "Registration_eventId_ticketTypeId_status_idx"
  ON "Registration"("eventId", "ticketTypeId", "status");

CREATE INDEX "Registration_eventId_email_idx"
  ON "Registration"("eventId", "email");

CREATE INDEX "Registration_eventId_checkInAt_idx"
  ON "Registration"("eventId", "checkInAt");

CREATE INDEX "Registration_email_idx"
  ON "Registration"("email");

-- Session: schedule by track, speaker directory visibility, agenda time order.
CREATE INDEX "Session_eventId_trackId_idx"
  ON "Session"("eventId", "trackId");

CREATE INDEX "Session_eventId_isPublished_idx"
  ON "Session"("eventId", "isPublished");

CREATE INDEX "Session_eventId_startTime_idx"
  ON "Session"("eventId", "startTime");

-- SessionSignup: personal agenda / roster by registration.
CREATE INDEX "SessionSignup_registrationId_sessionId_idx"
  ON "SessionSignup"("registrationId", "sessionId");

CREATE INDEX "SessionSignup_registrationId_status_idx"
  ON "SessionSignup"("registrationId", "status");

-- BroadcastRecipient: status rollups during send / retry.
CREATE INDEX "BroadcastRecipient_broadcastId_status_idx"
  ON "BroadcastRecipient"("broadcastId", "status");
