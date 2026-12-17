// Shared unchanged by every instance with the English glossary. Choose real
// lookup results from each corpus, then check counts against its token index.
const { test, expect } = require('@playwright/test');
const glossary = require('../docs/data/glossary.json');
const tokens = require('../docs/data/tokens.json');

test.describe.configure({ timeout: 90000 });

const total = word => (tokens[word] || []).reduce((sum, [, count]) => sum + count, 0);
const union = entries => [...new Set(entries.flatMap(entry => entry.forms.map(([word]) => word)))];
const expectedTotal = entries => union(entries).reduce((sum, word) => sum + total(word), 0);

async function ready(page, url = '/?gran=play') {
  await page.goto(url);
  await page.waitForFunction(() => window.__contabulateReady === true, null, { timeout: 60000 });
  await expect(page.locator('#results tbody tr').first()).toBeVisible();
}

async function fixture(page) {
  // "insect" exercises the original Kafka example wherever it is available;
  // other languages can use another English word without changing this file.
  const found = await page.evaluate(() => {
    for (const query of ['insect', 'love', 'light', 'word', 'water', 'father', 'time', 'be']) {
      const entries = window.contabulateGlossary.search(query).map(result => result.entry);
      if (entries.length >= 2) return { query, entries };
    }
    return null;
  });
  expect(found, 'the corpus has an English lookup with multiple suggestions').not.toBeNull();
  return found;
}

async function lookup(page, found) {
  await page.fill('#lexiconInput', found.query);
  const items = page.locator('.lexicon-item');
  await expect(items).toHaveCount(found.entries.length);
  await expect(items.first().locator('.lexicon-lemma')).toHaveText(found.entries[0].lemma);
  return items;
}

async function expectPattern(page, entries) {
  await expect(page.locator('#matchMode')).toHaveValue('regex');
  const pattern = await page.inputValue('#q');
  const regex = new RegExp(pattern, 'iu');
  expect(Object.keys(tokens).filter(word => regex.test(word)).sort()).toEqual(union(entries).sort());
  // A whole-word union must not accidentally match a longer word containing a
  // selected spelling, even when that longer word is absent from this corpus.
  for (const word of union(entries)) {
    expect(regex.test(`zzz${word}zzz`)).toBe(false);
  }
  return pattern;
}

async function hitTotal(page) {
  if (await page.locator('#segmentsPageSize').isVisible()) {
    await page.selectOption('#segmentsPageSize', '250');
  }
  let count = 0;
  for (;;) {
    const cells = await page.locator('td[data-key="t0_count"]').allTextContents();
    count += cells.reduce((sum, cell) => sum + Number(cell.replace(/,/g, '')), 0);
    const next = page.locator('#segmentsNextPage');
    if (!await next.isVisible() || !await next.isEnabled()) return count;
    const previous = await page.locator('#segmentsPageInfo').textContent();
    await next.click();
    await expect(page.locator('#segmentsPageInfo')).not.toHaveText(previous);
  }
}

test('selected translations become one exact union, one column, and a reusable URL', async ({ page, context }) => {
  await ready(page);
  const found = await fixture(page);
  await page.fill('#q', 'existing draft');
  const items = await lookup(page, found);
  const use = page.locator('.lexicon-use-selected');
  await expect(use).toHaveText('Use selected (0)');
  await expect(use).toBeDisabled();
  for (let i = 0; i < found.entries.length; i++) {
    const box = items.nth(i).getByRole('checkbox', { name: `Select ${found.entries[i].lemma}`, exact: true });
    await box.check();
    await expect(box).toBeChecked();
    await expect(use).toHaveText(`Use selected (${i + 1})`);
    await expect(page.locator('#lexiconResults')).toBeVisible();
    await expect(page.locator('#q')).toHaveValue('existing draft');
    await expect(page.locator('th[data-key="t0_count"]')).toHaveCount(0);
  }
  await use.click();
  await expect(page.locator('#lexiconResults')).toBeHidden();
  await expect(page.locator('#q')).toBeFocused();
  await expectPattern(page, found.entries);
  await page.click('#addColumnBtn');
  await expect(page.locator('th[data-key="t0_count"]')).toBeVisible();
  await expect(page.locator('th[data-key="t1_count"]')).toHaveCount(0);
  expect(await hitTotal(page)).toBe(expectedTotal(found.entries));

  const fresh = await context.newPage();
  await ready(fresh, page.url());
  await expect(fresh.locator('th[data-key="t0_count"]')).toBeVisible();
  await expect(fresh.locator('th[data-key="t1_count"]')).toHaveCount(0);
  expect(await hitTotal(fresh)).toBe(expectedTotal(found.entries));
  await fresh.close();
});

test('shared written forms are counted once when their dictionary entries are combined', async ({ page }) => {
  // Some dictionary builds assign every spelling to only one lemma. Use a
  // controlled overlapping glossary with real corpus words, so this counting
  // regression still runs there and is independent of that build policy.
  const query = 'selectionfixture';
  const words = Object.keys(tokens).filter(word => total(word) > 0).slice(0, 3);
  const entries = glossary.lemmas.slice(0, 2).map((entry, i) => ({
    ...entry,
    root: undefined,
    def: query,
    en: [query],
    w: [[query, 1]],
    forms: [words[0], words[i + 1]].map(word => [word, total(word)]),
  }));
  const forms = Object.fromEntries(words.map((word, i) =>
    [word, [total(word), [query], i === 0 ? [0, 1] : [i - 1]]]));
  await page.route('**/data/glossary.json', route => route.fulfill({
    json: { meta: glossary.meta, source: glossary.source, forms, lemmas: entries },
  }));
  await ready(page);
  const found = await page.evaluate(query => ({
    query, entries: window.contabulateGlossary.search(query).map(result => result.entry),
  }), query);
  expect(found.entries).toHaveLength(2);
  const items = await lookup(page, found);
  await items.nth(0).locator('.lexicon-select').check();
  await items.nth(1).locator('.lexicon-select').check();
  await page.locator('.lexicon-use-selected').click();
  await expectPattern(page, entries);
  const separateTotals = entries.reduce((sum, entry) => sum + expectedTotal([entry]), 0);
  expect(separateTotals).toBeGreaterThan(expectedTotal(entries));
  await page.click('#addColumnBtn');
  await expect(page.locator('th[data-key="t0_count"]')).toBeVisible();
  expect(await hitTotal(page)).toBe(expectedTotal(entries));
});

test('keyboard selection can be edited, dismissed, reopened, and inserted with Enter', async ({ page }) => {
  await ready(page);
  const found = await fixture(page);
  await lookup(page, found);
  const boxes = page.locator('.lexicon-select');
  const use = page.locator('.lexicon-use-selected');
  await boxes.nth(0).focus();
  await page.keyboard.press('Space');
  await expect(boxes.nth(0)).toBeChecked();
  await boxes.nth(1).check();
  await boxes.nth(0).uncheck();
  await expect(use).toHaveText('Use selected (1)');
  await page.locator('.lexicon-clear-selection').click();
  await expect(page.locator('.lexicon-select:checked')).toHaveCount(0);
  await expect(use).toBeDisabled();
  await boxes.nth(0).check();
  await boxes.nth(1).check();

  await page.keyboard.press('Escape');
  await expect(page.locator('#lexiconResults')).toBeHidden();
  await expect(page.locator('#lexiconInput')).toBeFocused();
  // Escape leaves focus here; clicking the same input must reopen the draft.
  await page.locator('#lexiconInput').click();
  await expect(use).toHaveText('Use selected (2)');
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();
  // Clicking outside also keeps the draft for this same lookup.
  await page.locator('#q').click();
  await expect(page.locator('#lexiconResults')).toBeHidden();
  await page.locator('#lexiconInput').click();
  await expect(use).toHaveText('Use selected (2)');
  await page.press('#lexiconInput', 'Enter');
  await expect(page.locator('#lexiconResults')).toBeHidden();
  await expectPattern(page, found.entries.slice(0, 2));

  await page.locator('#lexiconInput').click();
  await expect(use).toHaveText('Use selected (0)');
  await expect(use).toBeDisabled();
  await expect(page.locator('.lexicon-select:checked')).toHaveCount(0);
  // With no selection, Enter retains the single-word shortcut.
  await page.press('#lexiconInput', 'Enter');
  await expectPattern(page, found.entries.slice(0, 1));
});

test('query edits immediately discard stale choices and Escape cancels the delayed popup', async ({ page }) => {
  await ready(page);
  const found = await fixture(page);
  await page.fill('#q', 'existing draft');
  await lookup(page, found);
  await page.locator('.lexicon-select').first().check();
  await page.clock.install();
  const state = await page.locator('#lexiconInput').evaluate(input => {
    input.value = 'zzzzzzzzzzzzzzzz';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const results = document.getElementById('lexiconResults');
    return { hidden: results.classList.contains('is-hidden'), checked: results.querySelectorAll(':checked').length };
  });
  expect(state).toEqual({ hidden: true, checked: 0 });
  // Enter before the debounce expires must not insert the old selected word.
  await page.press('#lexiconInput', 'Enter');
  await expect(page.locator('#q')).toHaveValue('existing draft');
  await expect(page.locator('#lexiconResults')).toContainText('No word in this text is glossed with that');
  await page.fill('#lexiconInput', found.query);
  await page.press('#lexiconInput', 'Escape');
  await page.clock.fastForward(200);
  await expect(page.locator('#lexiconResults')).toBeHidden();
  await page.locator('#q').click();
  await page.locator('#lexiconInput').click();
  await expect(page.locator('.lexicon-use-selected')).toHaveText('Use selected (0)');
  await expect(page.locator('.lexicon-select:checked')).toHaveCount(0);
});

test('reopening before the debounce expires keeps keyboard focus on the checkbox', async ({ page }) => {
  await ready(page);
  const found = await fixture(page);
  await page.clock.install();
  await page.locator('#lexiconInput').evaluate((input, query) => {
    input.value = query;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('q').focus();
    input.focus();
  }, found.query);
  const first = page.locator('.lexicon-select').first();
  await first.focus();
  await page.clock.fastForward(200);
  await expect(first).toBeFocused();
  await page.keyboard.press('Space');
  await expect(first).toBeChecked();
  await expect(page.locator('.lexicon-use-selected')).toHaveText('Use selected (1)');
});

test('multiple choices and the combined action fit and work on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  const found = await fixture(page);
  const items = await lookup(page, found);
  await items.nth(0).locator('.lexicon-select').check();
  await items.nth(1).locator('.lexicon-select').check();
  const use = page.locator('.lexicon-use-selected');
  await expect(use).toHaveText('Use selected (2)');
  await use.scrollIntoViewIfNeeded();
  const bounds = await use.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(391);
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(widths.page).toBeLessThanOrEqual(widths.viewport + 1);
  await use.click();
  await expect(page.locator('#lexiconResults')).toBeHidden();
  await expectPattern(page, found.entries.slice(0, 2));
});
