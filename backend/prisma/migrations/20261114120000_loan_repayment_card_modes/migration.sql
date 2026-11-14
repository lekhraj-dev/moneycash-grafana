-- Razorpay can collect by card, netbanking, or wallet in addition to UPI.
ALTER TABLE `loan_repayment`
  MODIFY COLUMN `payment_mode` ENUM('UPI', 'NEFT', 'IMPS', 'CASH', 'CARD', 'NETBANKING', 'WALLET') NOT NULL;
