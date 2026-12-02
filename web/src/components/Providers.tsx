'use client';

import React from 'react';
import { AuthProvider } from '@/components/auth/AuthProvider';
import { BiometricLockScreen } from '@/components/auth/BiometricLockScreen';
import { ToastProvider } from '@/components/ui/Toast';
import { PwaProvider } from '@/components/pwa/PwaProvider';
import { FinanceStoreProvider } from '@/components/finance/FinanceStoreProvider';
import { SmsProvider } from '@/components/sms/SmsProvider';
import { SmsPermissionModal } from '@/components/sms/SmsPermissionModal';
import { SmsSyncModal } from '@/components/sms/SmsSyncModal';
import { SetupWizardModal } from '@/components/setup/SetupWizardModal';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <PwaProvider>
        <ToastProvider>
          <FinanceStoreProvider>
            <SmsProvider>
              {children}
              <BiometricLockScreen />
              <SmsPermissionModal />
              <SmsSyncModal />
              <SetupWizardModal />
            </SmsProvider>
          </FinanceStoreProvider>
        </ToastProvider>
      </PwaProvider>
    </AuthProvider>
  );
}
