import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export function verifyR8(base, candidate, basePath, candidatePath, outputPath, digest) {
  assert.equal(base.engine, 'e7fe0f553d6f3b8fcecc3cb902239418fa42403e45e6644bc394a98070140bab');
  assert.notEqual(candidate.engine, base.engine);
  const expected = ['part-59', 'part-64', 'part-95', 'part-99'];
  const equivalence = [];
  for (const [id, before] of base.out) {
    const after = candidate.out.get(id);
    assert.ok(after, id);
    assert.equal(after.sha256, before.sha256, id);
    assert.equal(digest(after.lotEvidence), digest(before.lotEvidence), id);
    if (id === 'M12') {
      const changed = Object.keys(before.fields).filter(key => before.fields[key] !== after.fields[key]);
      assert.ok(changed.includes('parts') && changed.every(key => key === 'parts' || key === 'eligibility'), 'M12 output changed outside parts/eligibility');
      assert.equal(after.parts.length, before.parts.length);
      assert.deepEqual(after.parts.filter((part, index) => digest(part) !== digest(before.parts[index])).map(part => part.id), expected);
      for (const id of expected) {
        const original = before.parts.find(part => part.id === id);
        const current = after.parts.find(part => part.id === id);
        assert.equal(original.context, 'operative_candidate');
        assert.equal(current.context, 'prohibited');
        assert.ok(current.contextReasons.includes('planalto_repealed_placeholder'));
        assert.equal(digest({ ...current, context: original.context, contextReasons: original.contextReasons, ruleId: original.ruleId }), digest(original));
      }
    } else {
      assert.equal(digest(after.fields), digest(before.fields), id);
    }
    equivalence.push({ id, verdict: id === 'M12' ? 'intended' : 'equivalent', neutralSha256: digest(after.fields) });
  }

  const ledger = root => readFileSync(join(root, 'docs/anatomy/e9-acceptances.json'), 'utf8');
  const original = ledger(basePath);
  const updated = ledger(candidatePath);
  assert.ok(updated.startsWith(original.slice(0, -'\n  ]\n}\n'.length) + ',\n'));
  const oldRows = JSON.parse(original).acceptances;
  const appended = JSON.parse(updated).acceptances.slice(oldRows.length);
  const prior = oldRows.filter(row => row.engineBuildHash === base.engine);
  assert.equal(oldRows.length, 157);
  assert.equal(prior.length, 31);
  assert.equal(appended.length, 35);
  for (const row of appended) {
    const sample = candidate.out.get(row.sampleId);
    assert.ok(sample?.readingComplete && sample.cell === row.cellId && sample.entrySha256 === row.entrySha256, row.sampleId);
    assert.equal(row.engineBuildHash, candidate.engine);
    assert.equal(row.scope, 'offline');
  }
  for (const row of prior) {
    assert.equal(base.out.get(row.sampleId)?.entrySha256, row.entrySha256);
    assert.equal(appended.filter(next => next.sampleId === row.sampleId && next.cellId === row.cellId).length, 1);
  }
  const accepted = projection => projection.cells.filter(cell => cell.accepted).map(cell => cell.id);
  const oldCells = accepted(base.projection);
  const newCells = accepted(candidate.projection);
  assert.equal(oldCells.length, 26);
  assert.equal(newCells.length, 30);
  assert.ok(oldCells.every(cell => newCells.includes(cell)));
  assert.deepEqual(newCells.filter(cell => !oldCells.includes(cell)).sort(), [
    'confaz--ajuste-sinief--medio', 'confaz--convenio-icms--medio', 'confaz--protocolo-icms--grande', 'confaz--protocolo-icms--medio',
  ]);
  const ancestry = projection => {
    const readings = [...projection.out.values()].flatMap(sample => sample.reading ? [sample.reading.operativeAncestry] : []);
    const violations = readings.flatMap(reading => reading.prohibitedAncestorParts);
    assert.deepEqual(violations, []);
    return { readings: readings.length, operativeCandidates: readings.reduce((sum, reading) => sum + reading.operativeCandidates, 0), violations };
  };
  const additions = [...candidate.out].filter(([id]) => !base.out.has(id)).map(([id, sample]) =>
    ({ id, cell: sample.cell, size: sample.size, complete: sample.readingComplete, rawSha256: sample.sha256, neutralSha256: digest(sample.fields) }));
  const report = { baseEngine: base.engine, candidateEngine: candidate.engine, equivalence, changedM12Parts: expected,
    additions, ancestry: { base: ancestry(base), candidate: ancestry(candidate) },
    ledger: { preserved: oldRows.length, revalidated: prior.length, newlyAccepted: appended.length - prior.length },
    matrix: { accepted: newCells.length, covered: candidate.projection.coveredRequired, required: candidate.projection.grid.required } };
  const data = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(join(outputPath, 'proof.json'), data);
  console.log('R8 proof digest:', digest(report));
}
