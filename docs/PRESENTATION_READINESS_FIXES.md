# Presentation readiness fixes

Base: the complete `resume-interview-project-optimized(1).zip` supplied for source verification. Apply only to that version (or check differences first if you have made additional edits). No new npm dependencies, API keys, model changes, MongoDB migration, layout redesign, or GitHub writes are required.

## Fixed and verified on the exact demonstration PDF

The fictional `Sample_CS_Student_Resume.pdf` is retained as a test fixture, so the exact original PDF extraction path is tested on future runs. It is not a real candidate's resume.

| Field | Before | After |
|---|---:|---:|
| Skills | 22 | 22 |
| Projects | 4 | 3 |
| Internships | 2 | 1 |
| Education entries | 2 | 1 |
| Certifications | 0 | 2 |
| Required skill mentions | 2/6 | 5/6 |

- Recognize combined certifications/achievements and certifications/awards headings. Keep explicit credential entries separate from projects and from unrelated achievements. Mixed sections use conservative heuristics; an unfamiliar credential may still be missed.
- Separate month-only first endpoints of date ranges (e.g. `Jun - Jul 2026`) and single month/year dates from company and technology text. Preserve the original date precision; do not invent missing dates.
- Recognize experience headings, preserve bulletless responsibility sentences and retain project descriptions until the next identifiable heading. Keep coursework out of degree-entry counts.
- Store optional `parsedResume.coursework` and display it separately. The coverage display uses exact names or curated aliases, distinguishes listed skills from listed coursework, and never treats either as verified proficiency. The sample's OOP and DSA are listed skills; DBMS is listed coursework; SQL and Git are listed skills. Problem Solving is not explicitly listed. The required-skill selection and assessment engine are otherwise unchanged.
- Resume analysis uses bounded structured facts, instructs the model not to claim earned credentials or verified proficiency, checks the result shape and rejects common explicit credential claims in summary/strengths with a labelled deterministic fallback. The parsed certification panel is the source of displayed credential facts. This narrow check is not a general hallucination guarantee.
- Compact and detailed technical question prompts require explicit algorithmic constraints. The existing deterministic technical quality validator rejects a common underspecified sorted-array merge case with `missing-storage-contract`. Bounded repair handles only rejected slots; a mock regression verifies the other five remain unchanged. This does not guarantee the correctness of all technical questions. The generation prompt version is advanced to `interview-evidence-v2` to separate cached generations.
- Replace `Local-first AI` with `AI-powered preparation` in the landing page, keeping the optional local provider supported. Improve upload rejection message contrast in both themes. No other layout or visual changes.

## Test evidence

`npm test` executed on Node.js v22.16.0 in the isolated source copy, with `.env` excluded: **255 passed, 0 failed (30 test files)**, including 13 additional test cases. The exact demo PDF has been parsed directly. The earlier repository fixture retained 16 skills, 2 projects, 1 experience, 2 education entries and 2 certifications. The earlier real-resume sample retained all four certifications. The Java experiment PDF was rejected. No private resume or secret is included in the patch.

The tests use mocked AI responses and isolated Mongoose schema checks; this run did not use live Groq, a physical microphone, a real MongoDB instance, or a browser rendering session. The separate integration test remains outside the default test command. The new quality gate remains a targeted heuristic, not human-level validation. Verify the real application locally.

## Apply and verify

1. Back up or commit your current project. Stop the server.
2. Extract the patch contents into the root of the existing project (where `package.json` lives), allowing replacement of affected files. The patch includes full affected files from the supplied ZIP, so reconcile any edits you made to them since uploading that ZIP.
3. Run `npm test`, then `npm start`. Hard-refresh with Ctrl+Shift+R.
4. Upload the exact demonstration PDF again and run a **new** resume analysis. Previous MongoDB sessions contain their original parsed snapshot, so they will not be reparsed automatically. The existing saved interviews and scores are deliberately not migrated or deleted.
5. Select the six demo skills. Check that five are mentioned, including DBMS labelled as coursework, and only Problem Solving is not explicitly mentioned. Check the 3/1/1/2 project/experience/education/certificate counts.
6. Generate a fresh Technical Skills & Concepts set. The new guard applies to new questions, not existing saved questions. Regenerating an existing category may replace its answers; prefer a new session for the demonstration.
7. Retake report screenshots of the landing page, analysis, resume details, coverage, invalid-PDF rejection and technical question. Include full answer and score if documenting a grading example. Verify voice transcripts manually before evaluation.

Update the capstone report and research paper after local acceptance if they describe the new build: the automated-test count is now 255/255, 30 test files, and the parser/coverage details have changed. Previously reported measurements refer to the earlier build. These documents were not edited by this patch.
