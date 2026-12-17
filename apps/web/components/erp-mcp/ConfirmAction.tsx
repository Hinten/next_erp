'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Group, Modal, PasswordInput, Stack, Text } from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { EmailAuthProvider, reauthenticateWithCredential } from 'firebase/auth';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/erp-mcp/console';

interface Props {
  title: string;
  confirm: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  children: ReactNode;
  destructive?: boolean;
  recent?: boolean;
}

/** Final confirmation for this exact revision. Only Firebase Auth receives the password. */
export function ConfirmAction({
  title,
  confirm,
  onClose,
  onConfirm,
  children,
  destructive,
  recent,
}: Props) {
  const { user } = useAuth();
  const [needsPassword, setNeedsPassword] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const [hasPassword, setHasPassword] = useState(false);
  const submit = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async () => {
      if (recent) {
        if (!user?.email) return;
        const token = await user.getIdTokenResult();
        const age = Date.now() - Number(token.claims.auth_time) * 1000;
        if (needsPassword || !Number.isFinite(age) || age < 0 || age >= 9 * 60_000) {
          if (!password.current?.value) {
            setNeedsPassword(true);
            return;
          }
          const credential = EmailAuthProvider.credential(user.email, password.current.value);
          password.current.value = '';
          setHasPassword(false);
          await reauthenticateWithCredential(user, credential);
          await user.getIdToken(true);
        }
      }
      await onConfirm();
      onClose();
    },
  });
  return (
    <Modal
      opened
      onClose={() => {
        if (!submit.isPending) onClose();
      }}
      title={title}
      centered
      closeOnClickOutside={false}
      withCloseButton={!submit.isPending}
    >
      <Stack>
        {children}
        {recent && !user?.email && <Alert color="red">Entre novamente com sua conta do ERP.</Alert>}
        {needsPassword && (
          <>
            <Text size="sm">Por segurança, confirme a senha de {user?.email}.</Text>
            <PasswordInput
              label="Senha do ERP"
              autoComplete="current-password"
              ref={password}
              onChange={(e) => setHasPassword(Boolean(e.currentTarget.value))}
              disabled={submit.isPending}
              autoFocus
            />
          </>
        )}
        {submit.isError && (
          <Alert color="red" role="alert">
            {submit.error instanceof FirebaseError
              ? 'Não foi possível confirmar sua identidade. Confira a senha e tente novamente.'
              : errorMessage(submit.error)}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" disabled={submit.isPending} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            color={destructive ? 'red' : undefined}
            disabled={Boolean(recent && !user?.email) || (needsPassword && !hasPassword)}
            loading={submit.isPending}
            onClick={() => submit.mutate()}
          >
            {confirm}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
