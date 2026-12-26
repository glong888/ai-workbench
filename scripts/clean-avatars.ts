import { closeIdentity, getIdentityDb, setUserAvatar } from "@/db/identity";
import { avatarNeedsCleaning, processAvatarData } from "@/lib/avatar-server";

// 一次性清理：为旧头像去除 EXIF 等元数据。可重复执行，--dry-run 只统计不写入。
const dryRun = process.argv.includes("--dry-run");

try {
  const rows = getIdentityDb().prepare("SELECT id, avatar_data FROM users WHERE avatar_data IS NOT NULL ORDER BY id").all();
  let cleaned = 0;
  for (const row of rows) {
    const id = Number(row.id);
    const avatar = String(row.avatar_data);
    try {
      if (!(await avatarNeedsCleaning(avatar))) continue;
      const next = await processAvatarData(avatar);
      if (!dryRun) setUserAvatar(id, next);
      cleaned++;
    } catch (error) {
      console.error(`用户 #${id} 的头像未处理：${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
  console.log(`${dryRun ? "[dry-run] " : ""}共 ${rows.length} 个头像，${dryRun ? "需要清理" : "已清理"} ${cleaned} 个。`);
} finally {
  closeIdentity();
}
