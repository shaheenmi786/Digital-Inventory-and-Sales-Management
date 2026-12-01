import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../services/api';
import { Check, Mail, X } from 'lucide-react';

type VerificationState = 'loading' | 'success' | 'error';

export const VerifyEmailPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const [state, setState] = useState<VerificationState>('loading');
  const [message, setMessage] = useState('Verifying your email address...');

  useEffect(() => {
    let active = true;
    if (!token) {
      setState('error');
      setMessage('This verification link is missing its token.');
      return () => {
        active = false;
      };
    }

    api.post('/auth/verify-email', { token })
      .then((response) => {
        if (active) {
          setState('success');
          setMessage(response.data.message || 'Your email has been verified.');
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setState('error');
          setMessage(error instanceof Error ? error.message : 'Unable to verify this email address.');
        }
      });

    return () => {
      active = false;
    };
  }, [token]);

  const StatusIcon = state === 'success' ? Check : state === 'error' ? X : Mail;

  return (
    <div className="aurora-canvas min-h-screen flex items-center justify-center p-4 relative text-slate-100">
      <div className="aurora-blades-wrapper">
        <div className="aurora-blade-crimson" />
        <div className="aurora-blade-coral" />
        <div className="aurora-blade-amber" />
      </div>
      <div className="svg-grain-overlay" />
      <main className="glass-panel-dark relative z-10 w-full max-w-md p-8 text-center border border-rose-500/20">
        <StatusIcon className={`w-12 h-12 mx-auto mb-4 ${state === 'error' ? 'text-rose-400' : 'text-emerald-400'}`} />
        <h1 className="text-xl font-bold text-white">
          {state === 'loading' ? 'Verifying email' : state === 'success' ? 'Email verified' : 'Verification failed'}
        </h1>
        <p role={state === 'error' ? 'alert' : 'status'} className="mt-3 text-sm text-slate-300">{message}</p>
        {state !== 'loading' && (
          <Link to="/login" className="keycap-btn-primary inline-flex justify-center w-full py-3 mt-6 text-xs">
            Go to Sign In
          </Link>
        )}
      </main>
    </div>
  );
};

export default VerifyEmailPage;
