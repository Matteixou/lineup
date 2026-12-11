import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../src/client/game-client';
import { ApiError } from '../src/net/api';
import { AuthScreen } from '../src/ui/AuthScreen';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AuthScreen (F01, F02)', () => {
  it('signale les champs vides, relie l’erreur au champ et y place le focus', async () => {
    const user = userEvent.setup();
    const login = vi.spyOn(client, 'login');
    render(<AuthScreen />);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));

    const email = screen.getByLabelText('E-mail');
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(email.getAttribute('aria-describedby')).toContain('error');
    expect(screen.getAllByText('Champ obligatoire.')).toHaveLength(2);
    expect(document.activeElement).toBe(email);
    expect(login).not.toHaveBeenCalled();
  });

  it('vérifie l’inscription avec les règles du serveur', async () => {
    const user = userEvent.setup();
    const register = vi.spyOn(client, 'register').mockResolvedValue();
    render(<AuthScreen />);
    await user.click(screen.getByRole('button', { name: /Créer un compte/ }));
    await user.type(screen.getByLabelText('Pseudo'), 'a b');
    await user.type(screen.getByLabelText('E-mail'), 'alice@example.test');
    await user.type(screen.getByLabelText('Mot de passe'), 'court');
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(
      screen.getByText(/3 à 20 lettres ou chiffres, sans espace\.$/, { selector: '.field-error' }),
    ).toBeTruthy();
    expect(screen.getByText(/de 10 à 128 caractères/)).toBeTruthy();
    expect(register).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Pseudo'));
    await user.type(screen.getByLabelText('Pseudo'), 'alice');
    await user.clear(screen.getByLabelText('Mot de passe'));
    await user.type(screen.getByLabelText('Mot de passe'), 'motdepasse-solide');
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(register).toHaveBeenCalledWith({
      username: 'alice',
      email: 'alice@example.test',
      password: 'motdepasse-solide',
    });
  });

  it('affiche l’erreur du serveur sur le bon champ', async () => {
    const user = userEvent.setup();
    vi.spyOn(client, 'register').mockRejectedValue(
      new ApiError(
        409,
        {
          type: 'about:blank',
          title: 'Conflit',
          status: 409,
          errors: [{ path: 'username', message: 'pris' }],
        },
        null,
      ),
    );
    render(<AuthScreen />);
    await user.click(screen.getByRole('button', { name: /Créer un compte/ }));
    await user.type(screen.getByLabelText('Pseudo'), 'alice');
    await user.type(screen.getByLabelText('E-mail'), 'alice@example.test');
    await user.type(screen.getByLabelText('Mot de passe'), 'motdepasse-solide');
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));

    expect(screen.getByRole('alert').textContent).toBe('Ce pseudo est déjà pris.');
    expect(screen.getByLabelText('Pseudo').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText('Pseudo'));
  });
});
