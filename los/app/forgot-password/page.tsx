import Image from 'next/image';
import { ForgotPasswordForm } from '@/components/ui/forgot-password-form';
import styles from '@/app/login/login.module.css';

export default function ForgotPasswordPage() {
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <div className={styles.logoPlate}>
          <Image
            src="/images/moneycash-logo.png"
            alt="MoneyCash"
            width={957}
            height={379}
            sizes="(max-width: 640px) 60vw, 230px"
            className={styles.logoImage}
            priority
          />
        </div>

        <ForgotPasswordForm />
      </section>
    </main>
  );
}
