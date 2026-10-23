-- CreateTable
CREATE TABLE `entity_note` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `uuid` CHAR(36) NOT NULL,
    `entity_type` ENUM('LEAD', 'APPLICATION', 'LOAN') NOT NULL,
    `entity_id` BIGINT UNSIGNED NOT NULL,
    `note` VARCHAR(2000) NOT NULL,
    `created_by_user_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `entity_note_uuid_key`(`uuid`),
    INDEX `entity_note_entity_type_entity_id_created_at_idx`(`entity_type`, `entity_id`, `created_at`),
    INDEX `entity_note_created_by_user_id_idx`(`created_by_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `entity_note`
  ADD CONSTRAINT `entity_note_created_by_user_id_fkey`
  FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
