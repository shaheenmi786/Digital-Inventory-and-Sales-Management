import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { Eye, EyeOff, Lock, Mail, Store, ArrowRight } from 'lucide-react';
import { Role } from '../types';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('OWNER');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const authenticatedRole = await login(identifier, password, role);
      navigate(authenticatedRole === 'STAFF' ? '/orders' : '/dashboard');
    } catch (err: any) {
      setError(err.message || 'Login failed.');
    } finally {
      setLoading(false);
    }
  };

  const identifierLabel = role === 'OWNER'
    ? 'Owner Email, Mobile, or Business ID'
    : role === 'STAFF'
      ? 'Staff Email, Mobile, or Staff ID'
      : 'E-mail address / Mobile number';
  const identifierPlaceholder = role === 'OWNER'
    ? 'Enter your email, mobile number, or business ID'
    : role === 'STAFF'
      ? 'Enter your email, mobile number, or staff account ID'
      : 'Enter your email or mobile number';
  const registerPath = role === 'CUSTOMER' ? '/register-customer' : '/register-owner';
  const registerLabel = role === 'CUSTOMER' ? 'Create customer account' : 'Register';

  return (
    <div className="aurora-canvas min-h-screen flex items-center justify-center p-4 relative">
      {/* Living Animated Aurora Background Blades */}
      <div className="aurora-blades-wrapper">
        <div className="aurora-blade-crimson" />
        <div className="aurora-blade-coral" />
        <div className="aurora-blade-amber" />
      </div>

      {/* SVG Grain Overlay */}
      <div className="svg-grain-overlay" />

      <div className="w-full max-w-md relative z-10">
        {/* Brand Header */}
        <div className="text-center mb-8">
          <Link to="/login" className="inline-block group">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-tr from-rose-600 via-rose-500 to-amber-500 text-white shadow-[0_0_24px_rgba(244,63,94,0.5)] mb-3 group-hover:scale-105 transition-transform">
              <Store className="w-8 h-8" />
            </div>
          </Link>
          <h1 className="text-2xl font-black tracking-tight text-white">
            Digital Store Console
          </h1>
        </div>

        {/* 3D Glassy Form Card */}
        <div className="glass-panel-dark p-8 border border-rose-500/20 shadow-[0_20px_50px_rgba(0,0,0,0.8)]">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-lg font-bold text-white">SIGN IN</h2>
              <p className="text-xs text-slate-400 mt-0.5">Sign in to your store console</p>
            </div>
          </div>

          {error && (
            <div className="mb-5 p-3 rounded-xl bg-rose-950/40 border border-rose-800 text-xs font-semibold text-rose-300">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-role" className="block text-[11px] font-mono font-bold text-slate-400 mb-1.5 uppercase tracking-wider">
                Sign in as
              </label>
              <select
                id="login-role"
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="w-full px-3 py-2.5 text-xs font-medium rounded-xl bg-[#090d16] border border-slate-800 text-white focus:outline-none focus:border-rose-500 transition-all"
              >
                <option value="OWNER">Owner</option>
                <option value="STAFF">Staff</option>
                <option value="CUSTOMER">Customer</option>
              </select>
              {role === 'CUSTOMER' && (
                <Link
                  to="/register-customer"
                  className="block mt-2 rounded-xl border border-rose-500/30 bg-rose-950/20 px-3 py-2 text-center text-xs font-semibold text-rose-300 hover:bg-rose-950/40"
                >
                  New customer? Create customer account
                </Link>
              )}
            </div>
            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-400 mb-1.5 uppercase tracking-wider">
                {identifierLabel}
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={identifierPlaceholder}
                  autoComplete="username"
                  className="w-full pl-10 pr-4 py-2.5 text-xs font-medium rounded-xl bg-[#090d16] border border-slate-800 text-white placeholder-slate-500 focus:outline-none focus:border-rose-500 transition-all font-mono"
                />
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] font-mono font-bold text-slate-400 uppercase tracking-wider">
                  Enter Password
                </label>
                <Link
                  to="/forgot-password"
                  className="text-xs font-semibold text-rose-400 hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-10 pr-10 py-2.5 text-xs font-medium rounded-xl bg-[#090d16] border border-slate-800 text-white placeholder-slate-500 focus:outline-none focus:border-rose-500 transition-all font-mono"
                />
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-3 text-slate-500 hover:text-white"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="keycap-btn-primary w-full py-3 text-xs mt-2 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Signing in...' : 'Sign In'}
              <ArrowRight className="w-4 h-4 ml-1" />
            </button>
          </form>

          {/* Footer links */}
          {role !== 'CUSTOMER' && (
            <div className="mt-6 text-center text-xs text-slate-400">
              or
              <div className="mt-2">
                Don&apos;t have an account?{' '}
                <Link to={registerPath} className="font-bold text-rose-400 hover:underline">
                  {registerLabel}
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default LoginPage;
