// As cenas de line-*.test.js, divididas em arquivos para rodarem ao mesmo tempo. Cada uma sai igual nos dois jeitos de gravar a
// linha (k, em line-page.js). Dados fictícios.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheet, suggested, replaced, open, outside, covered, linesOf, TURNS, GAPS, COLORS, DATA } from './line-page.js';

const where = ({ deg, rotate }, { name }) => `texto ${deg}, página ${rotate}, ${name}`;
const sizeOf = (kind, { name }) => (kind === 'email' && name.startsWith('17') ? 6 : 7);

/** A área sugerida para um tipo de dado: em todas as linhas, com os 16 giros. */
export function suggestionCases(kind) {
  for (const deg of [0, 90, 180, 270]) test(`área sugerida (${kind}), texto a ${deg}`, async () => {
    for (const turn of TURNS.filter((each) => each.deg === deg)) for (const line of linesOf()) {
      const made = (k) => sheet({ ...turn, ...line, data: DATA[kind], size: sizeOf(kind, line), k });
      const [usual, scene] = [made(1), made(-1)];
      const [before, marks] = [await suggested(usual), await suggested(scene)];
      assert.equal(marks.length, 1, where(turn, line));
      assert.ok(outside(usual, 'data', []) === 1, 'sem tarja, o dado todo está à vista');
      assert.ok(outside(scene, 'data', marks) <= 0.01, `${where(turn, line)}: ${outside(scene, 'data', marks)}`);
      assert.ok(outside(scene, 'rest', marks) >= outside(usual, 'rest', before) - 0.01, `${where(turn, line)}: o vizinho`);
    }
  });
}

/** A área sugerida com folga entre letras e palavras: a mesma nos dois jeitos. */
export function suggestionGapCases() {
  for (const gap of GAPS) test(`área sugerida, letras ${gap.letter}, palavras ${gap.word}`, async () => {
    for (const turn of [TURNS[0], TURNS[8]]) for (const line of linesOf()) {
      const [usual, scene] = [1, -1].map((k) => sheet({ ...turn, ...line, ...gap, k }));
      const [before, marks] = [await suggested(usual), await suggested(scene)];
      assert.equal(marks.length, before.length, where(turn, line));
      for (const name of ['data', 'rest']) assert.ok(Math.abs(outside(scene, name, marks) - outside(usual, name, before)) <= 0.01, `${where(turn, line)}: ${name}`);
    }
  });
}

/** A área trocada pelo "Trocar texto": a mesma nos dois jeitos, e cobre o texto antigo. */
export function replaceAreaCases() {
  for (const deg of [0, 90, 180, 270]) test(`área trocada, texto a ${deg}`, async () => {
    for (const turn of TURNS.filter((each) => each.deg === deg)) for (const line of linesOf()) {
      const [usual, scene] = [1, -1].map((k) => sheet({ ...turn, ...line, k }));
      const [before, marks] = [await replaced(await open(usual.file), usual), await replaced(await open(scene.file), scene)];
      assert.ok(marks.length && marks.length === before.length, where(turn, line));
      for (const name of ['data', 'rest']) assert.equal(outside(scene, name, marks), 0, `${where(turn, line)}: ${name}`);
      marks.forEach((mark, i) => { for (const side of ['x0', 'y0', 'x1', 'y1']) assert.ok(Math.abs(mark[side] - before[i][side]) < 0.001, `${where(turn, line)}: ${side}`); });
    }
  });
}

const gone = (found, name) => assert.deepEqual({ letters: found.letters, copied: found.copied, image: found.image }, { letters: false, copied: false, image: 0 }, name);

/** Nada do dado no arquivo nem no texto copiado, com ele coberto. both: nos dois jeitos, com o resto da linha igual. */
function check({ name, cover, color = 'black', lines, turns = [TURNS[0], TURNS[8]], gaps = [{}], both = false }) {
  test(name, async () => {
    for (const turn of turns) for (const gap of gaps) for (const line of lines) {
      const made = (k) => sheet({ ...turn, ...line, ...gap, ...COLORS[color], k });
      const found = await covered(made(-1), cover);
      const label = `${where(turn, line)} ${JSON.stringify(gap)}`;
      gone(found, label);
      if (cover !== 'image') assert.equal(found.read, 0, label); // na beira da imagem do "Editar" (#79), só as letras contam
      if (!both) continue;
      const usual = await covered(made(1), cover);
      gone(usual, `${label}, do outro jeito`);
      assert.ok(Math.abs(found.dark - usual.dark) <= usual.dark * 0.02, `${label}: resto da linha ${found.dark} e ${usual.dark}`);
    }
  });
}

/** Sem cobrir, o dado aparece em tudo o que as outras cenas conferem. */
function control() {
  test('controle: o dado que ninguém cobriu aparece nas letras, na cópia, na imagem do PDF e na do leitor', async () => {
    const [line] = linesOf([17]).slice(-1);
    for (const k of [1, -1]) {
      const black = await covered(sheet({ ...line, k }), 'awayHand');
      assert.ok(black.image > 0 && black.read > 0, JSON.stringify(black));
      const paper = await covered(sheet({ ...line, ...COLORS.paper, k }), 'awayImage');
      assert.ok(paper.letters && paper.copied, JSON.stringify(paper));
    }
  });
}

export function replaceCases(part) {
  control();
  if (part === 'lines') check({ name: 'texto trocado', cover: 'replace', lines: linesOf() });
  if (part === 'turns') {
    const turns = TURNS.filter(({ deg, rotate }) => rotate || deg % 180);
    check({ name: 'texto trocado, nos outros giros', cover: 'replace', lines: linesOf([17]).slice(-1), turns });
    check({ name: 'texto trocado, com folga', cover: 'replace', lines: linesOf([17]).slice(-1), gaps: GAPS });
  }
}

export function coverCases(part) {
  control();
  const long = linesOf([17]);
  if (part === 'image') check({ name: 'sob a imagem do "Editar", letra da cor do papel', cover: 'image', color: 'paper', lines: linesOf() });
  if (part === 'colors') for (const color of ['black', 'near']) for (const cover of ['image', 'hand']) check({ name: `${cover}, ${color}`, cover, color, lines: long.slice(1), both: true, turns: [TURNS[0]] });
  if (part === 'hand') {
    check({ name: 'sob a tarja, letra da cor do papel', cover: 'hand', color: 'paper', lines: linesOf([0, 17]) });
    for (const cover of ['image', 'hand']) check({ name: `${cover}, letra que não se vê`, cover, color: 'unseen', lines: long.slice(-1), both: true });
    check({ name: 'sob a imagem do "Editar", com folga', cover: 'image', color: 'paper', lines: long.slice(-1), gaps: GAPS });
  }
}
