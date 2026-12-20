// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=rcpt_... -e KEY_ID=1 apps/api/load/k6.js   (after load/seed.sql, on a scratch database)
// The API needs WHATSAPP_APP_SECRET=load-secret, and RATE_LIMIT_PER_MINUTE and UPLOAD_RATE_LIMIT_PER_MINUTE raised: every request
// comes from one address and one key. Accountants read receipts and approve them, employees send signed WhatsApp messages,
// and photos are uploaded and read with OCR.
import http from "k6/http";
import crypto from "k6/crypto";
import encoding from "k6/encoding";
import exec from "k6/execution";
import { check, sleep } from "k6";
import { Trend } from "k6/metrics";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const PHOTO = open("../demo/receipts/fuel.jpg", "b");
const tagged = (name) => ({
  headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" },
  tags: { name },
});
const finished = new Trend("receipt_read", true);

export const options = {
  scenarios: {
    accountants: {
      executor: "ramping-vus",
      exec: "accountant",
      stages: [
        { duration: "10s", target: 20 },
        { duration: "30s", target: 20 },
        { duration: "5s", target: 0 },
      ],
    },
    messages: { executor: "constant-arrival-rate", exec: "message", rate: 20, timeUnit: "1s", duration: "40s", preAllocatedVUs: 20 },
    photos: { executor: "constant-arrival-rate", exec: "photo", rate: 2, timeUnit: "1s", duration: "40s", preAllocatedVUs: 30 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:list}": ["p(95)<200"],
    "http_req_duration{name:receipt}": ["p(95)<200"],
    "http_req_duration{name:approve}": ["p(95)<300"],
    "http_req_duration{name:exports}": ["p(95)<200"],
    "http_req_duration{name:webhook}": ["p(95)<200"],
    "http_req_duration{name:upload}": ["p(95)<300"],
    receipt_read: ["p(95)<5000"],
    checks: ["rate>0.99"],
  },
};

const ok = (name) => ({ [`${name} 200`]: (r) => r.status === 200 });
export function accountant() {
  const list = http.get(`${BASE}/v1/receipts?limit=20&offset=${Math.floor(Math.random() * 90) * 20}`, tagged("list"));
  check(list, ok("list"));
  check(http.get(`${BASE}/v1/receipts/${list.json("receipts.0.id")}`, tagged("receipt")), ok("receipt"));
  check(http.get(`${BASE}/v1/exports`, tagged("exports")), ok("exports"));
  // Each accountant works through receipts of their own.
  const mine = http.get(`${BASE}/v1/receipts?status=review&limit=1&offset=${exec.vu.idInTest * 5}`, tagged("list")).json("receipts.0");
  if (mine && mine.readBy === "ocr" && mine.total < 7000) {
    const res = http.post(`${BASE}/v1/receipts/${mine.id}/approve`, '{"allowDuplicate":true}', {
      ...tagged("approve"),
      // Two accountants may pick the same one while the list moves: the second is told so.
      responseCallback: http.expectedStatuses(200, 409),
    });
    check(res, { "approve 200 or 409": (r) => r.status === 200 || r.status === 409 });
  }
  sleep(1);
}

export function message() {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: String(500000 + Number(__ENV.KEY_ID)) },
              messages: [
                {
                  id: `wamid.${Date.now()}.${exec.scenario.iterationInTest}`,
                  from: String(33600000001 + (exec.scenario.iterationInTest % 20)),
                  type: "text",
                  text: { body: "avec un client" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = `sha256=${crypto.hmac("sha256", "load-secret", body, "hex")}`;
  const res = http.post(`${BASE}/webhooks/whatsapp`, body, {
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    tags: { name: "webhook" },
  });
  check(res, { "message stored": (r) => r.status === 200 && r.json("results.0") === "note" });
}

export function setup() {
  return { employee: http.get(`${BASE}/v1/employees?limit=1`, tagged("employees")).json("employees.0.id") };
}
export function photo({ employee }) {
  const start = Date.now();
  // Bytes after the end of a JPEG are ignored, and make each photo a different file.
  const tail = `${start}-${exec.scenario.iterationInTest}`;
  const file = new Uint8Array(PHOTO.byteLength + tail.length);
  file.set(new Uint8Array(PHOTO));
  for (let i = 0; i < tail.length; i++) file[PHOTO.byteLength + i] = tail.charCodeAt(i);
  const res = http.post(
    `${BASE}/v1/receipts`,
    JSON.stringify({ employeeId: employee, file: encoding.b64encode(file.buffer) }),
    tagged("upload"),
  );
  check(res, { "upload 202": (r) => r.status === 202 });
  let receipt = { status: "queued" };
  for (let i = 0; i < 100 && receipt.status === "queued"; i++) {
    sleep(0.2);
    receipt = http.get(`${BASE}/v1/receipts/${res.json("id")}`, tagged("receipt")).json();
  }
  check(receipt, { "photo read": (r) => r.total === 7200 });
  finished.add(Date.now() - start);
}
