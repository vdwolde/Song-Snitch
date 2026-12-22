// The final standings both screens share (src/ui.tsx), rendered to markup.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Leaderboard } from '../src/ui';

// [name, has the winner border, has the trophy] per row, top to bottom.
function rows(scores: Record<string, number>) {
  const players = Object.entries(scores).map(([name, score]) => ({ id: name, name, colour: 'pink' as const, connected: true, score, submittedCount: 1 }));
  return renderToStaticMarkup(createElement(Leaderboard, { players }))
    .split('<li')
    .slice(1)
    .map((li) => [/(Ann|Ben|Cat)/.exec(li)![1], li.includes('class="winner"'), li.includes('aria-label="Winner"')]);
}

test('best score first, and every top score wins, also at 0', () => {
  assert.deepEqual(rows({ Ann: 1, Ben: 3, Cat: 3 }), [['Ben', true, true], ['Cat', true, true], ['Ann', false, false]]);
  assert.deepEqual(rows({ Ann: 0, Ben: 0 }), [['Ann', true, true], ['Ben', true, true]]);
});
