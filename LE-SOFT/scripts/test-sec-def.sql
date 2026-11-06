GRANT EXECUTE ON FUNCTION test_sec_def() TO PUBLIC;
SET ROLE test_fenced_client;
SELECT test_sec_def();
RESET ROLE;
