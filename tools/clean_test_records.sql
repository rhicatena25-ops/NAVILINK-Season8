-- 1) LOOK first: records created by the security self-test (program/name saved from a list or object)
SELECT student_id, name, program, year_level, status, archived
FROM students
WHERE program LIKE '{%' OR program LIKE '[%' OR name LIKE '[%' OR name LIKE '{%';

-- 2) If every row above is a test record, remove them
--    (NAVILINK itself only archives students, so this is done here in the database).
DELETE FROM students
WHERE student_id <> '2026-1001'
  AND (program LIKE '{%' OR program LIKE '[%' OR name LIKE '[%' OR name LIKE '{%');

-- 3) If student 2026-1001 appears in step 1, restore its program by hand (edit the value):
-- UPDATE students SET program = 'YOUR PROGRAM HERE' WHERE student_id = '2026-1001';
