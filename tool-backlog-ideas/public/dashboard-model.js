export function evaluateIdeas(ideas) {
  if (!Array.isArray(ideas)) throw new Error('Некорректный ответ сервера');
  const validBase = i => i && typeof i.title === 'string' &&
    Number.isFinite(i.benefit) && i.benefit >= 1 && i.benefit <= 5 &&
    Number.isFinite(i.confidence) && i.confidence >= 0 && i.confidence <= 100 &&
    Number.isFinite(i.effort) && i.effort > 0;
  const priority = i => i.benefit * (i.confidence / 100) / i.effort;
  const maximum = ideas.reduce((max, i) => validBase(i) && Number.isFinite(priority(i)) ? Math.max(max, priority(i)) : max, 0);
  return ideas.map((idea, index) => {
    const valid = validBase(idea) && Number.isFinite(priority(idea)) &&
      Number.isInteger(idea.assessment?.score) && idea.assessment.score >= 1 && idea.assessment.score <= 10;
    const components = valid ? {
      feasibility: 60 * idea.assessment.score / 10,
      priority: maximum > 0 ? 20 * priority(idea) / maximum : 0,
      benefit: 10 * idea.benefit / 5,
      confidence: 10 * idea.confidence / 100,
    } : null;
    const score = components ? Object.values(components).reduce((sum, value) => sum + value, 0) : null;
    const category = score === null ? 'unknown' : score >= 50 && idea.assessment.score >= 5 ? 'good' : 'bad';
    return { idea, index, priority: validBase(idea) && Number.isFinite(priority(idea)) ? priority(idea) : null, components, score, category };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.index - b.index);
}
