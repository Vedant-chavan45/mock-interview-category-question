/* Deterministic, conservative skill-name equivalence. No fuzzy matching or
 * inference of proficiency. Coursework is separate from listed skills. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ResumeSkillCoverage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
    .replace(/&/g, ' and ').replace(/[‐‑‒–—-]/g, ' ')
    .replace(/[^\p{L}\p{N}+#.]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const groups = [
    ['DSA', 'Data Structures and Algorithms', 'Data Structure and Algorithms'],
    ['OOP', 'Object-Oriented Programming', 'Object Oriented Programming'],
    ['DBMS', 'Database Management System', 'Database Management Systems'],
    ['RDBMS', 'Relational Database Management System', 'Relational Database Management Systems'],
    ['OS', 'Operating System', 'Operating Systems'],
    ['REST API', 'REST APIs', 'RESTful API', 'RESTful APIs'],
    ['JS', 'JavaScript'], ['TS', 'TypeScript'],
    ['Node.js', 'NodeJS'], ['React.js', 'ReactJS', 'React'],
    ['C++', 'CPP'], ['C#', 'C Sharp'],
    ['SQL', 'Structured Query Language'], ['ML', 'Machine Learning'],
    ['AI', 'Artificial Intelligence'], ['NLP', 'Natural Language Processing'],
    ['CI/CD', 'Continuous Integration and Continuous Delivery'],
  ];
  const aliases = new Map(groups.flatMap(group => group.map(name => [normalize(name), normalize(group[0])])));
  const canonicalSkill = name => aliases.get(normalize(name)) || normalize(name);
  function requiredSkillCoverage(required, parsed) {
    const skills = new Set((Array.isArray(parsed?.skills) ? parsed.skills : []).map(canonicalSkill).filter(Boolean));
    const coursework = new Set((Array.isArray(parsed?.coursework) ? parsed.coursework : []).map(canonicalSkill).filter(Boolean));
    return (Array.isArray(required) ? required : []).filter(name => typeof name === 'string' && name.trim()).map(skill => {
      const key = canonicalSkill(skill);
      return { skill, source: skills.has(key) ? 'skills' : coursework.has(key) ? 'coursework' : 'not-mentioned' };
    });
  }
  return { canonicalSkill, requiredSkillCoverage };
});
