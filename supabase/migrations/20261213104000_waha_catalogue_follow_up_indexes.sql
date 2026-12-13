-- Bound the recent conversation and submitted-reply checks by exact contact.
CREATE INDEX gtr_waha_inbox_inbound_contact_time
  ON private.gtr_waha_event_inbox (session,account_id,generation,(event->>'sender'),received_at)
  WHERE event->>'kind'='inbound';

CREATE INDEX gtr_waha_support_reply_contact_completion
  ON private.gtr_waha_support_reply_intents (customer_link_id,completed_at DESC,id DESC)
  WHERE completed_at IS NOT NULL;
