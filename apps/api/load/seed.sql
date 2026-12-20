-- Load-test data: 100,000 receipts of 50 companies. The company under test has 2,000, with 1,500 booked entries in 15 exports.
-- psql "$DATABASE_URL" -v key_id=<api_keys.id> -f apps/api/load/seed.sql
INSERT INTO api_keys (name, key_hash) SELECT 'load ' || g, lpad(g::text, 64, '0') FROM generate_series(1, 49) g;
CREATE TEMP TABLE k AS SELECT id FROM api_keys WHERE id = :key_id OR name LIKE 'load %';
INSERT INTO companies (api_key_id, name, siren, wa_phone_number_id, next_entry) SELECT id, 'Atelier Durand', '900000001', (500000 + id)::text, 1501 FROM k;
INSERT INTO employees (api_key_id, name, phone, code) SELECT k.id, 'Employee ' || g, (33600000000 + g)::text, 'E' || g FROM k, generate_series(1, 20) g;
INSERT INTO receipts (api_key_id, employee_id, wa_message_id, media_id, file, file_type, file_hash, status, read_by, kind, supplier, issued_on,
                      category, total, vat, customer)
SELECT k.id, e.id, 'load-' || g, 'm', decode(repeat('ffd8ff00', 5000), 'hex'), 'image/jpeg', md5(k.id || '-' || g) || md5(g || '-' || k.id),
       CASE WHEN g <= 1500 THEN 'approved' ELSE 'review' END, 'ocr', 'receipt', 'Shop ' || g % 300, current_date - g % 365, 'meal', 1100 + g,
       jsonb_build_array(jsonb_build_object('rate', 1000, 'base', 1000 + g, 'tax', 100)), 'Atelier Durand'
FROM k, generate_series(1, 2000) g JOIN employees e ON e.code = 'E' || (1 + g % 20) WHERE e.api_key_id = k.id;
INSERT INTO exports (api_key_id) SELECT k.id FROM k, generate_series(1, 15);
INSERT INTO entries (api_key_id, number, receipt_id, receipt_date, approved_on, label, expense_account, total, vat, employee_account,
                     employee_code, employee_name, export_id)
SELECT r.api_key_id, r.n, r.id, r.issued_on, current_date, r.supplier, '625600', r.total, 100, '467000', 'E1', 'Employee 1', x.id
FROM (SELECT *, row_number() OVER (PARTITION BY api_key_id ORDER BY id) AS n FROM receipts WHERE status = 'approved') r
JOIN (SELECT id, api_key_id, row_number() OVER (PARTITION BY api_key_id ORDER BY id) AS n FROM exports) x
  ON x.api_key_id = r.api_key_id AND x.n = 1 + (r.n - 1) / 100;
ANALYZE;
