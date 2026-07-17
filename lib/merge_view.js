// lib/merge_view.js
//
// Server-side renderer for the system-rule merge page. We do the
// HTML assembly here (not in the template) because the home-grown
// template engine in app/render.js doesn't support nested template
// literals — and trying to cram the whole change list into one
// `{{! ... }}` expression makes the engine's parser fall over.
//
// Public surface:
//   renderMergeSummary(byKind, t) -> the "N changes" header line
//   renderMergeItems(changes, t)  -> the <ul> of side-by-side items
//   renderMergeFooter(t, setId)   -> the Apply / Decide-later footer
//   renderNothingToDo(t)          -> the empty-state card
//
// Each function takes a t() (i18n translator) so the merge UI text
// follows the page locale. Numbers (counts) are still formatted
// server-side from the byKind object — the labels are translated.
//
// All output is HTML-safe: values are escaped, then interpolated
// into fixed HTML skeletons. No string concatenation of user
// input into HTML, ever.

function esc(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Plural-aware count helper. Picks the right i18n key based on n.
function plural(t, oneKey, otherKey, n) {
  return t(n === 1 ? oneKey : otherKey, { n });
}

// ---------- summary ----------

export function renderMergeSummary(byKind, t) {
  const add = byKind.add || 0;
  const conflict = byKind.conflict || 0;
  const remove = byKind.remove || 0;
  const total = add + conflict + remove;
  const parts = [];
  if (add)      parts.push(`<span class="badge badge-add">${plural(t, 'rule_set_merge.summary.add_one', 'rule_set_merge.summary.add_other', add)}</span>`);
  if (conflict) parts.push(`<span class="badge badge-conflict">${plural(t, 'rule_set_merge.summary.conflict_one', 'rule_set_merge.summary.conflict_other', conflict)}</span>`);
  if (remove)   parts.push(`<span class="badge badge-remove">${plural(t, 'rule_set_merge.summary.removal_one', 'rule_set_merge.summary.removal_other', remove)}</span>`);
  if (parts.length === 0) return '';
  return `<p class="merge-summary">
    <strong>${total}</strong> ${total === 1 ? t('common.change') : t('common.changes_other')}:
    ${parts.join(' ')}
  </p>`;
}

// ---------- one change item ----------

function renderOneSide(label, cls, rule) {
  if (!rule) return '';
  const cat = rule.cat_name
    ? `<span class="cat-dot" style="background:#888"></span> ${esc(rule.cat_name)}`
    : `<em class="muted">—</em>`;
  return `<div class="side ${cls}">
    <h4>${esc(label)}</h4>
    <dl class="kv">
      <dt>Pattern</dt><dd><code>${esc(rule.match_pattern)}</code></dd>
      <dt>Match</dt><dd>${esc(rule.match_field)} ${esc(rule.match_type)}</dd>
      <dt>Priority</dt><dd>${esc(rule.priority)}</dd>
      <dt>Category</dt><dd>${cat}</dd>
      ${rule.notes ? `<dt>Notes</dt><dd>${esc(rule.notes)}</dd>` : ''}
      <dt>Enabled</dt><dd>${rule.enabled ? '✓' : '·'}</dd>
    </dl>
  </div>`;
}

function renderActions(index, kind, t) {
  // One action block per kind. Checked = the "safe" default that
  // preserves user customizations (matches GitHub's PR defaults).
  if (kind === 'add') {
    return `<label><input type="radio" name="d-${index}" value="take_system" checked /> ${t('rule_set_merge.actions.take_system')} (${t('rule_set_merge.actions.add_to_my_set')})</label>
            <label><input type="radio" name="d-${index}" value="skip" /> ${t('rule_set_merge.actions.skip')} (${t('rule_set_merge.actions.dont_add')})</label>`;
  }
  if (kind === 'conflict') {
    return `<label><input type="radio" name="d-${index}" value="take_system" /> ${t('rule_set_merge.actions.take_system')} (${t('rule_set_merge.actions.overwrite_mine')})</label>
            <label><input type="radio" name="d-${index}" value="keep_yours" checked /> ${t('rule_set_merge.actions.keep_yours')}</label>
            <label><input type="radio" name="d-${index}" value="edit" /> ${t('rule_set_merge.actions.edit_mine')}</label>
            <label><input type="radio" name="d-${index}" value="skip" /> ${t('rule_set_merge.actions.skip')} (${t('rule_set_merge.actions.skip_for_now')})</label>`;
  }
  if (kind === 'remove') {
    return `<label><input type="radio" name="d-${index}" value="delete" checked /> ${t('rule_set_merge.actions.delete_mine')}</label>
            <label><input type="radio" name="d-${index}" value="keep_yours" /> ${t('rule_set_merge.actions.keep_mine_custom')}</label>
            <label><input type="radio" name="d-${index}" value="skip" /> ${t('rule_set_merge.actions.skip')} (${t('rule_set_merge.actions.skip_for_now')})</label>`;
  }
  return '';
}

function renderOneChange(change, index, t) {
  const kind = change.kind;
  const pattern = kind === 'remove' ? change.user.match_pattern : change.sys.match_pattern;
  const hint = {
    add:      t('rule_set_merge.kind.add'),
    conflict: t('rule_set_merge.kind.conflict'),
    remove:   t('rule_set_merge.kind.remove'),
  }[kind] || '';

  return `<li class="merge-item merge-${esc(kind)}">
    <header class="merge-header">
      <span class="badge badge-${esc(kind)}">${esc(kind)}</span>
      <code class="merge-pattern">${esc(pattern)}</code>
      <span class="muted small">${esc(hint)}</span>
    </header>
    <div class="merge-side-by-side">
      ${renderOneSide(t('rule_set_merge.side_system'), 'side-system', change.sys)}
      ${renderOneSide(t('rule_set_merge.side_yours'),  'side-yours',  change.user)}
    </div>
    <div class="merge-actions">
      ${renderActions(index, kind, t)}
    </div>
  </li>`;
}

export function renderMergeItems(changes, t) {
  if (!Array.isArray(changes) || changes.length === 0) return '';
  return `<ul class="merge-list">
    ${changes.map((c, i) => renderOneChange(c, i, t)).join('\n')}
  </ul>`;
}

// ---------- footer + empty state ----------

export function renderMergeFooter(t, setId) {
  return `<footer class="merge-footer">
    <button type="submit" class="primary">${t('actions.apply_selected')}</button>
    <a class="link muted" href="/rule-sets">${t('actions.decide_later')}</a>
    <span class="muted small" style="margin-left:auto">${t('rule_set_merge.identical_hidden')}</span>
  </footer>`;
}

export function renderNothingToDo(t) {
  return `<div class="card">
    <p><strong>${t('rule_set_merge.nothing_to_do')}</strong></p>
    <p class="muted">🎉</p>
    <p><a class="link" href="/rule-sets">${t('actions.back_to_rule_sets')}</a></p>
  </div>`;
}
