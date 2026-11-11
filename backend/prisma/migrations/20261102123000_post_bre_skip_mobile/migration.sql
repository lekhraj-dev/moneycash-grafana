-- Mobiles that skip production post-BRE. Removals stay on the row for audit.
CREATE TABLE `post_bre_skip_mobile` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `mobile_number` CHAR(10) NOT NULL,
    `reason` VARCHAR(500) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `added_by_user_id` BIGINT UNSIGNED NOT NULL,
    `added_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `removed_by_user_id` BIGINT UNSIGNED NULL,
    `removed_at` DATETIME(3) NULL,

    UNIQUE INDEX `post_bre_skip_mobile_mobile_number_key`(`mobile_number`),
    INDEX `post_bre_skip_mobile_is_active_added_at_idx`(`is_active`, `added_at`),
    INDEX `post_bre_skip_mobile_added_by_user_id_idx`(`added_by_user_id`),
    INDEX `post_bre_skip_mobile_removed_by_user_id_idx`(`removed_by_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `post_bre_skip_mobile`
  ADD CONSTRAINT `post_bre_skip_mobile_added_by_user_id_fkey`
  FOREIGN KEY (`added_by_user_id`) REFERENCES `user`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `post_bre_skip_mobile`
  ADD CONSTRAINT `post_bre_skip_mobile_removed_by_user_id_fkey`
  FOREIGN KEY (`removed_by_user_id`) REFERENCES `user`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
