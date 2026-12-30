// The lesson list tutors see. Every grade has the same set.
// To add lesson pair 2 to a skill, add its number: pairs: [1, 2].
// To link a lesson plan, add it to LINKS (this file is public, so keep the
// Google Doc's own sharing limited to your tutors).
export const GRADES = [['K', 'Kindergarten'], ['1', '1st grade'], ['2', '2nd grade'], ['3', '3rd grade'], ['4', '4th grade'], ['5', '5th grade']];

export const SKILLS = [
  { code: 'PA', name: 'Phonemic awareness', pairs: [1] },
  { code: 'PHON', name: 'Phonics', pairs: [1] },
  { code: 'FLU', name: 'Fluency', pairs: [1] },
  { code: 'VOCAB', name: 'Vocabulary', pairs: [1] },
  { code: 'COMP', name: 'Comprehension', pairs: [1] },
];

export const PARTS = { a: 'Tutor-led', b: 'Student-led' };

export const LINKS = {
  // 'G1-PA-1a': 'https://docs.google.com/document/d/...',
};

export const gradeCode = (g) => (g === 'K' ? 'K' : 'G' + g);
export const lessonsFor = (g) => SKILLS.flatMap((s) => s.pairs.flatMap((n) => ['a', 'b'].map((p) => `${gradeCode(g)}-${s.code}-${n}${p}`)));
export function lessonName(id) {
  const [g, code, part] = id.split('-');
  const skill = SKILLS.find((s) => s.code === code);
  return `${skill ? skill.name : code} ${part} · ${g === 'K' ? 'Kindergarten' : 'Grade ' + g[1]}`;
}
