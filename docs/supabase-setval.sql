select setval(pg_get_serial_sequence('"FoodEntries"', 'Id'), coalesce((select max("Id") from "FoodEntries"), 1));
select setval(pg_get_serial_sequence('"ChatHistory"', 'Id'), coalesce((select max("Id") from "ChatHistory"), 1));
select setval(pg_get_serial_sequence('"DevNotes"',    'Id'), coalesce((select max("Id") from "DevNotes"), 1));
select setval(pg_get_serial_sequence('"Meals"',       'Id'), coalesce((select max("Id") from "Meals"), 1));
