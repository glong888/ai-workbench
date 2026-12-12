import Image from "next/image";
import { User, Bot, Sparkles, Zap, Trophy } from "lucide-react";
import styles from "./Avatar.module.css";

interface AvatarDisplayProps {
  avatarData?: string;
  avatarUrl?: string;
  userId: number;
  size?: "small" | "medium" | "large";
}

const defaultAvatars = [
  { icon: User, color: "#3b82f6" },     // 蓝色
  { icon: Bot, color: "#8b5cf6" },      // 紫色
  { icon: Sparkles, color: "#ec4899" }, // 粉色
  { icon: Zap, color: "#f59e0b" },      // 橙色
  { icon: Trophy, color: "#10b981" },   // 绿色
];

export function AvatarDisplay({ avatarData, avatarUrl, userId, size = "medium" }: AvatarDisplayProps) {
  const sizeClass = size === "small" ? styles.small : size === "large" ? styles.large : styles.medium;
  const pixels = size === "small" ? 32 : size === "large" ? 80 : 48;

  // 如果有自定义头像
  const src = avatarData?.startsWith("data:image") ? avatarData : avatarUrl;
  if (src) {
    return (
      <div className={`${styles.avatar} ${sizeClass}`}>
        <Image src={src} alt="用户头像" width={pixels} height={pixels} unoptimized className={styles.image} />
      </div>
    );
  }

  // 使用默认头像
  const avatarIndex = ((userId - 1) % 5);
  const { icon: Icon, color } = defaultAvatars[avatarIndex];

  return (
    <div className={`${styles.avatar} ${sizeClass}`} style={{ backgroundColor: color }}>
      <Icon className={styles.icon} />
    </div>
  );
}
