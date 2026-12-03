-- AlterEnum
-- 只新增值；PostgreSQL 不允許在同一個交易內使用剛新增的 enum 值，因此本 migration 不做任何資料更新。
ALTER TYPE "entry_source" ADD VALUE 'mcp';
