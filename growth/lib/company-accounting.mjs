// Only the existing daily balance worker touches the accounting service.
// The stored sample can identify missing inputs, never prove a month is closed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ageLimit = 30 * 3600000;
const validCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 100;

export function accountingReadiness({stateRoot, now}) {
  try {
    const folder = path.join(stateRoot, 'discovery');
    const privateStat = file => {
      const s = fs.lstatSync(file);
      assert(s.uid === process.getuid() && !(s.mode & 0o077));
      return s;
    };
    for (const dir of [stateRoot, folder]) assert(privateStat(dir).isDirectory());
    function bytes(name) {
      const file = path.join(folder, name + '.json'), s = privateStat(file);
      assert(s.isFile() && s.size <= 2 * 1024 ** 2);
      return fs.readFileSync(file);
    }
    function verified(name, expected) {
      const contents = bytes(name);
      assert.equal(sha(contents), expected);
      return JSON.parse(contents);
    }
    const refresh = JSON.parse(bytes('refresh'));
    assert(Array.isArray(refresh.failures) && !refresh.failures.some(f =>
      ['cloudflare-cron-health.json','freee-readiness.json'].includes(f.source)));
    const meta = JSON.parse(bytes('cloudflare-cron-health-meta'));
    assert(meta.profile === 'observe' && meta.method === 'fixed aggregate SELECT'
      && meta.current_run_evidence_version === 1 && meta.scope_days === 30);
    const raw = verified('cloudflare-cron-health', meta.raw_sha256);
    assert(raw.length === 1 && raw[0].success === true);
    const rows = raw[0].results.filter(r => r.job_name === 'freee_balance');
    assert.equal(rows.length, 1);
    const [row] = rows, sample = verified('freee-readiness', meta.readiness_sha256);
    const start = row.last_run, end = row.latest_finished, checked = Date.parse(meta.observed_at);
    assert(row.cron_expression === '0 1 * * *' && row.latest_thrown === 0 && row.latest_errors === 0
      && row.last_no_error === end && typeof row.latest_reason === 'string'
      && row.latest_reason.endsWith(' readiness=stored'));
    assert([start, end, checked, +now].every(Number.isSafeInteger) && start <= end && end <= checked
      && checked <= +now && +now - start <= ageLimit && sample.observed_at === new Date(start).toISOString());
    assert(sample.schema === 'freee_readiness_v2' && sample.window_days === 90
      && sample.complete_audit === false && sample.four_way_reconciliation === 'not_performed');
    assert([sample.expense_rows, sample.issued_invoice_rows, sample.file_rows, sample.confirmed_files,
      sample.unknown_attachments].every(validCount) && sample.confirmed_files <= sample.file_rows
      && sample.unknown_attachments <= sample.expense_rows);
    const next = sample.confirmed_files ? 'inspect_existing_file_box_documents'
      : sample.unknown_attachments ? 'verify_unknown_expense_attachments'
      : sample.expense_rows ? 'link_supplier_evidence_contract_and_delivery' : 'verify_expense_source_coverage';
    return { state:'verified_sample', observed_at:sample.observed_at, window_days:90,
      complete_audit:false, four_way_reconciliation:'not_performed', next_action:next,
      at_sample_limit:[sample.expense_rows, sample.issued_invoice_rows, sample.file_rows].includes(100),
      unknown_attachments:sample.unknown_attachments > 0 };
  } catch {
    return {state:'unverified'};
  }
}

export function accountingReport(sample) {
  if (sample?.state !== 'verified_sample') return '- The latest accounting sample could not be verified.';
  const action = {
    inspect_existing_file_box_documents:'Inspect the original documents in the file box.',
    verify_unknown_expense_attachments:'Check the missing expense attachment fields.',
    link_supplier_evidence_contract_and_delivery:'Match expenses to supplier documents, contracts and delivery evidence.',
    verify_expense_source_coverage:'Check the coverage of the expense source.',
  }[sample.next_action];
  return '- The 90-day accounting sample from ' + sample.observed_at + ' is limited to 100 rows per source. '
    + action + ' Four-way reconciliation and monthly close remain unverified.';
}
