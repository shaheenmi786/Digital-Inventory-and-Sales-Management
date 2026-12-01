import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { User, Mail, ArrowRight, Check } from 'lucide-react';
import { api } from '../services/api';

export const RegisterCustomerPage: React.FC = () => {
  const { registerCustomer } = useAuth();

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    address: '',
  });
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [registeredEmail, setRegisteredEmail] = useState('');
  const [resendLoading, setResendLoading] = useState(false);
  const [resendMessage, setResendMessage] = useState('');

  const passwordRules = [
    { label: 'At least 12 characters', met: formData.password.length >= 12 },
    { label: 'An uppercase and a lowercase letter', met: /[A-Z]/.test(formData.password) && /[a-z]/.test(formData.password) },
    { label: 'A number', met: /\d/.test(formData.password) },
    { label: 'A symbol', met: /[^A-Za-z0-9]/.test(formData.password) },
  ];
  const metPasswordRules = passwordRules.filter((rule) => rule.met).length;
  const passwordFeedback = !formData.password
    ? 'Start typing to check your password.'
    : metPasswordRules === passwordRules.length
      ? 'Strong password — all requirements met.'
      : metPasswordRules >= 2
        ? 'Getting stronger — complete the remaining requirements.'
        : 'Weak password — add more variety to meet the requirements.';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setResendMessage('');
    if (!passwordRules.every((rule) => rule.met)) {
      setError('Please meet all password requirements.');
      return;
    }
    if (formData.password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      await registerCustomer(formData);
      setRegisteredEmail(formData.email.trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Customer registration failed.';
      setError(message);
      if (message.toLowerCase().includes('verification email could not be sent')) {
        setRegisteredEmail(formData.email.trim());
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    setError('');
    setResendMessage('');
    setResendLoading(true);
    try {
      const response = await api.post('/auth/resend-verification', { email: registeredEmail });
      setResendMessage(response.data.message || 'Check your email for a new verification link.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend the verification email.');
    } finally {
      setResendLoading(false);
    }
  };

  return (
    <div className="aurora-canvas min-h-screen flex items-center justify-center p-4 relative text-slate-100">
      {/* Living Animated Aurora Background Blades */}
      <div className="aurora-blades-wrapper">
        <div className="aurora-blade-crimson" />
        <div className="aurora-blade-coral" />
        <div className="aurora-blade-amber" />
      </div>

      {/* SVG Grain Overlay */}
      <div className="svg-grain-overlay" />

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-6">
          <Link to="/login" className="inline-block group">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-gradient-to-tr from-rose-600 to-amber-500 text-white shadow-[0_0_20px_rgba(244,63,94,0.4)] mb-3 group-hover:scale-105 transition-transform">
              <User className="w-7 h-7" />
            </div>
          </Link>
          <h2 className="text-xl font-bold text-white">Customer Account Registration</h2>
        </div>

        <div className="glass-panel-dark p-8 border border-rose-500/20 shadow-[0_20px_50px_rgba(0,0,0,0.8)]">
          {error && <div role="alert" className="mb-4 p-3 bg-rose-950/40 border border-rose-800 text-rose-300 text-xs rounded-xl">{error}</div>}

          {registeredEmail ? (
            <div className="text-center text-sm text-slate-300">
              <Mail className="w-10 h-10 mx-auto mb-4 text-rose-400" />
              <h3 className="text-lg font-bold text-white">Verify your email</h3>
              <p className="mt-2">
                We sent a verification link to <strong className="text-white">{registeredEmail}</strong>.
                Verify your email before signing in.
              </p>
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={resendLoading}
                className="keycap-btn-primary w-full py-2.5 text-xs mt-5 disabled:opacity-50"
              >
                {resendLoading ? 'Sending...' : 'Resend verification email'}
              </button>
              {resendMessage && <p role="status" className="mt-3 text-xs text-emerald-300">{resendMessage}</p>}
              <div className="mt-5 text-xs text-slate-400">
                Already verified?{' '}
                <Link to="/login" className="font-bold text-rose-400 hover:underline">Sign In</Link>
              </div>
            </div>
          ) : (
          <>
            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1">Full Name *</label>
              <input
                type="text"
                required
                placeholder="e.g. Ananya Rao"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:outline-none focus:border-rose-500 text-white placeholder-slate-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1">Email Address *</label>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="e.g. ananya@kirana.com"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:outline-none focus:border-rose-500 text-white placeholder-slate-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1">Phone Number *</label>
              <input
                type="tel"
                required
                placeholder="e.g. +91 99001 77889"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:outline-none focus:border-rose-500 text-white placeholder-slate-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1">Delivery Address</label>
              <input
                type="text"
                placeholder="e.g. 3rd Floor, Shanthi Nilaya, Rajajinagar, Bengaluru"
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:outline-none focus:border-rose-500 text-white placeholder-slate-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1">Password *</label>
              <input
                type="password"
                required
                autoComplete="new-password"
                minLength={12}
                aria-describedby="password-feedback"
                placeholder="Create a strong password"
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:outline-none focus:border-rose-500 text-white placeholder-slate-500 font-mono"
              />
              <div id="password-feedback" aria-live="polite">
                <div className="flex gap-1 mt-2" aria-hidden="true">
                  {passwordRules.map((rule) => (
                    <span
                      key={rule.label}
                      className={`h-1 flex-1 rounded-full ${rule.met ? 'bg-emerald-400' : 'bg-slate-700'}`}
                    />
                  ))}
                </div>
                <p className={`mt-1 text-[10px] ${metPasswordRules === passwordRules.length ? 'text-emerald-300' : 'text-slate-400'}`}>
                  {passwordFeedback}
                </p>
                <ul className="mt-2 space-y-1 text-[10px] text-slate-400">
                  {passwordRules.map((rule) => (
                    <li key={rule.label} className="flex items-center gap-1.5">
                      <Check className={`w-3 h-3 ${rule.met ? 'text-emerald-400' : 'text-slate-600'}`} />
                      {rule.label}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1">Confirm Password *</label>
              <input
                type="password"
                required
                autoComplete="new-password"
                placeholder="Re-enter your password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#090d16] border border-slate-800 focus:outline-none focus:border-rose-500 text-white placeholder-slate-500 font-mono"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="keycap-btn-primary w-full py-2.5 text-xs mt-3 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Creating Account...' : 'Register Customer Account'}
              <ArrowRight className="w-4 h-4 ml-1" />
            </button>
          </form>

          <div className="mt-5 text-center text-xs text-slate-400">
            Already have an account?{' '}
            <Link to="/login" className="font-bold text-rose-400 hover:underline">
              Sign In
            </Link>
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );
};

export default RegisterCustomerPage;
