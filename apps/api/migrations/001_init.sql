CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One row per company. Approvals and exports lock it, so entry numbers have no gaps and no entry is exported twice.
CREATE TABLE companies (
  api_key_id          bigint PRIMARY KEY REFERENCES api_keys(id),
  name                text NOT NULL,
  siren               char(9) NOT NULL,
  -- The WhatsApp Business number that employees write to.
  wa_phone_number_id  text UNIQUE,
  -- Where the money owed to employees goes: an account of class 4.
  employee_account    text NOT NULL DEFAULT '467000' CHECK (employee_account ~ '^4\d{5}$'),
  next_entry          int NOT NULL DEFAULT 1
);

CREATE TABLE employees (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  name        text NOT NULL,
  phone       text NOT NULL CHECK (phone ~ '^\d{6,15}$'),
  -- The auxiliary account, such as DURAND.
  code        text NOT NULL,
  vehicle     text NOT NULL DEFAULT 'passenger' CHECK (vehicle IN ('passenger', 'utility')),
  active      boolean NOT NULL DEFAULT true,
  UNIQUE (api_key_id, phone),
  UNIQUE (api_key_id, code)
);

-- Every WhatsApp message that was accepted, so Meta's redeliveries change nothing.
CREATE TABLE inbound (
  api_key_id     bigint NOT NULL REFERENCES api_keys(id),
  wa_message_id  text NOT NULL,
  received_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, wa_message_id)
);

-- Money is in cents. vat: [{"rate": 1000, "base": 3864, "tax": 386}], with the rate in hundredths of a percent.
CREATE TABLE receipts (
  id             bigserial PRIMARY KEY,
  api_key_id     bigint NOT NULL REFERENCES api_keys(id),
  employee_id    bigint NOT NULL REFERENCES employees(id),
  wa_message_id  text,
  media_id       text,
  file           bytea,
  file_type      text CHECK (file_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  file_hash      char(64),
  note           text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'review', 'approved', 'rejected', 'replaced')),
  -- What a person has to look at before the receipt can be approved.
  problems       text[] NOT NULL DEFAULT '{}',
  read_by        text CHECK (read_by IN ('claude', 'ocr', 'person')),
  attempts       int NOT NULL DEFAULT 0,
  run_after      timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  kind           text CHECK (kind IN ('receipt', 'card_slip')),
  supplier       text,
  issued_on      date,
  category       text,
  total          int CHECK (total > 0),
  vat            jsonb NOT NULL DEFAULT '[]',
  customer       text,
  reject_reason  text,
  CHECK (media_id IS NOT NULL OR file IS NOT NULL),
  CHECK (status <> 'approved' OR (supplier IS NOT NULL AND issued_on IS NOT NULL AND category IS NOT NULL AND total IS NOT NULL))
);
CREATE INDEX receipts_due_idx ON receipts (run_after) WHERE status = 'queued';
CREATE INDEX receipts_list_idx ON receipts (api_key_id, id DESC);
CREATE INDEX receipts_status_idx ON receipts (api_key_id, status, id DESC);
CREATE INDEX receipts_employee_idx ON receipts (employee_id, id DESC);
-- The two ways in which a receipt can be a copy of another one.
CREATE INDEX receipts_same_file_idx ON receipts (api_key_id, file_hash);
CREATE INDEX receipts_same_purchase_idx ON receipts (api_key_id, issued_on, total);
CREATE UNIQUE INDEX receipts_message_idx ON receipts (api_key_id, wa_message_id);

CREATE TABLE exports (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exports_company_idx ON exports (api_key_id, id DESC);

-- One entry: the expense (total - vat) and the VAT to deduct on the debit side, the employee on the credit side.
-- The lines are derived from these columns, so an entry cannot be out of balance. Names are copied, so a later
-- change of an employee does not rewrite the books. Only export_id is ever updated.
CREATE TABLE entries (
  id                bigserial PRIMARY KEY,
  api_key_id        bigint NOT NULL REFERENCES api_keys(id),
  number            int NOT NULL,
  receipt_id        bigint NOT NULL UNIQUE REFERENCES receipts(id),
  receipt_date      date NOT NULL,
  approved_on       date NOT NULL,
  label             text NOT NULL,
  expense_account   text NOT NULL,
  total             int NOT NULL CHECK (total > 0),
  vat               int NOT NULL CHECK (vat >= 0 AND vat < total),
  employee_account  text NOT NULL,
  employee_code     text NOT NULL,
  employee_name     text NOT NULL,
  export_id         bigint REFERENCES exports(id),
  UNIQUE (api_key_id, number)
);
CREATE INDEX entries_export_idx ON entries (export_id);
CREATE INDEX entries_pending_idx ON entries (api_key_id) WHERE export_id IS NULL;

-- Messages to employees, written in the same transaction as the change they report and sent by the worker.
CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  receipt_id    bigint REFERENCES receipts(id),
  to_phone      text NOT NULL,
  body          text NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'skipped', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  provider_id   text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_due_idx ON outbox (run_after) WHERE status IN ('queued', 'sending');
CREATE INDEX outbox_receipt_idx ON outbox (receipt_id, id);
CREATE INDEX outbox_provider_idx ON outbox (api_key_id, provider_id);
