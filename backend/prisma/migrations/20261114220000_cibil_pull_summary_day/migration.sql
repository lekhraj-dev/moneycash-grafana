-- Closed-day CIBIL pull totals. The report reads these rows instead of scanning vendor_api_log.
CREATE TABLE `cibil_pull_summary_day` (
    `pulled_on` DATE NOT NULL,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`pulled_on`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `cibil_pull_summary` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `pulled_on` DATE NOT NULL,
    `provider_name` VARCHAR(100) NOT NULL,
    `total_hits` INTEGER NOT NULL,
    `http_4xx` INTEGER NOT NULL,
    `http_5xx` INTEGER NOT NULL,
    `successful` INTEGER NOT NULL,
    `unsuccessful` INTEGER NOT NULL,

    UNIQUE INDEX `cibil_pull_summary_pulled_on_provider_name_key`(`pulled_on`, `provider_name`),
    INDEX `cibil_pull_summary_pulled_on_idx`(`pulled_on`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `cibil_pull_summary`
  ADD CONSTRAINT `cibil_pull_summary_pulled_on_fkey`
  FOREIGN KEY (`pulled_on`) REFERENCES `cibil_pull_summary_day`(`pulled_on`)
  ON DELETE CASCADE ON UPDATE CASCADE;
