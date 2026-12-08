import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { weekKey, weekendDate, localDate, validBpm, sortScores, GROUPS, normalizeCode, formatCode, extractCode, type Score } from '../src/domain.ts';
describe('semana do culto em São Paulo', () => {
  it('mantém o repertório no domingo até meia-noite local', () => {
    assert.equal(weekKey(new Date('2026-10-12T02:59:59Z')), '2026-10-05');
    assert.equal(weekKey(new Date('2026-10-12T03:00:00Z')), '2026-10-12');
  });
  it('calcula sábado e domingo atravessando mês e ano', () => {
    assert.equal(weekendDate('2026-12-28', 'saturday').toISOString().slice(0,10), '2027-01-02');
    assert.equal(weekendDate('2026-12-28', 'sunday').toISOString().slice(0,10), '2027-01-03');
    assert.equal(localDate(new Date('2026-10-12T02:59:59Z')), '2026-10-11');
  });
});
it('limita o metrônomo a valores utilizáveis', () => {
  assert.equal(validBpm(0),80); assert.equal(validBpm(999),240); assert.equal(validBpm(20),30);
});
it('ordena os grupos antes da posição de upload e preserva a sequência dentro do grupo',()=>{
  const scores=GROUPS.slice().reverse().map((group,index)=>({id:String(index),group,position:index,title:group} as Score));
  assert.deepEqual(sortScores(scores).map(score=>score.group),GROUPS);
  assert.deepEqual(sortScores([{...scores[0],position:4,id:'b'},{...scores[0],position:2,id:'a'}]).map(score=>score.id),['a','b']);
});
it('reconhece o código da banda digitado, agrupado ou dentro do convite colado',()=>{
  assert.equal(normalizeCode(' k7qp-3mx9 2hda '),'K7QP3MX92HDA');
  assert.equal(formatCode('K7QP3MX92HDA'),'K7QP-3MX9-2HDA');
  assert.equal(formatCode('K7QP3'),'K7QP-3');
  assert.equal(extractCode('Banda Shalom\nCódigo da banda: K7QP-3MX9-2HDA\nAbra o Shalom e escolha Entrar na banda.\nhttps://shalomsetlist.pages.dev/#banda=K7QP3MX92HDA'),'K7QP3MX92HDA');
  assert.equal(extractCode('https://shalomsetlist.pages.dev/#banda=A1B2C3D4E5F6'),'A1B2C3D4E5F6');
  assert.equal(extractCode('a1b2c3d4e5f6'),'A1B2C3D4E5F6');
  assert.equal(extractCode('use K7QP 3MX9 2HDA amanhã'),'K7QP3MX92HDA');
});
