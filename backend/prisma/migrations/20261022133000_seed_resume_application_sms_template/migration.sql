-- Promotional SMS: remind the customer to apply or resume on moneycash.in.
INSERT INTO `sms_template`
  (`template_id`, `bearer_token`, `message`, `product`, `is_active`, `created_at`, `updated_at`)
VALUES
  (
    '1077094180',
    '2|0z2ssTUpIZyvSa06cj3VUzOI6QfynCLMMD6kWGG00b8b179d',
    'Click on www.moneycash.in to apply for the loan or to access your existing loan application.Thanks & Regards,MoneyCash',
    'Promotional',
    1,
    CURRENT_TIMESTAMP(3),
    CURRENT_TIMESTAMP(3)
  )
ON DUPLICATE KEY UPDATE
  `message` = VALUES(`message`),
  `product` = VALUES(`product`),
  `bearer_token` = VALUES(`bearer_token`),
  `is_active` = 1,
  `updated_at` = CURRENT_TIMESTAMP(3);
