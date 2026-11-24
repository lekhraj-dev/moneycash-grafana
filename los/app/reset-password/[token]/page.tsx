import type { Metadata } from 'next';
import Image from 'next/image';
import { ResetPasswordForm } from '@/components/ui/reset-password-form';
import styles from '@/app/login/login.module.css';

// The token is in the URL — keep it out of Referer headers sent to other origins.
export const metadata: Metadata = { referrer: 'no-referrer' };

export default async function ResetPasswordPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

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

        <ResetPasswordForm token={token} />
      </section>
    </main>
  );
}
