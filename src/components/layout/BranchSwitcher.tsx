import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useBranches } from '@/hooks/useBranches';
import { useAppStore } from '@/stores/appStore';
import { ChevronDown, Check, Search, Store, Globe, MapPin, RefreshCw } from 'lucide-react';
import { branchReadErrorMessage } from '@/utils/branchReadError';

export function BranchSwitcher() {
  const { user } = useAuthStore();
  const {
    branches,
    isError: branchesError,
    error: branchesErrorValue,
    refetch: refetchBranches,
    isFetching: branchesFetching,
  } = useBranches();
  const { selectedCity, setSelectedCity, selectedBranchId, setSelectedBranchId } = useAppStore();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const closeAndRefocus = useCallback(() => {
    setIsOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Escape closes and refocuses the trigger; Android BACK and any route
  // change close the dropdown instead of stranding it over the new page.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAndRefocus();
      }
    };
    const onHardwareBack = (event: Event) => {
      event.preventDefault();
      closeAndRefocus();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('burg:hardware-back', onHardwareBack);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('burg:hardware-back', onHardwareBack);
    };
  }, [isOpen, closeAndRefocus]);

  // Route change closes the dropdown. Listen to history events directly
  // (popstate for BrowserRouter, hashchange for HashRouter) instead of
  // useLocation so the switcher also renders outside a Router (tests,
  // error screens) without throwing.
  useEffect(() => {
    const close = () => setIsOpen(false);
    window.addEventListener('popstate', close);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('popstate', close);
      window.removeEventListener('hashchange', close);
    };
  }, []);

  const isGlobalRole =
    user?.role === 'brand_owner' ||
    user?.role === 'developer' ||
    user?.role === 'support' ||
    user?.role === 'regional_manager';

  const cities = useMemo(() => {
    const set = new Set<string>();
    branches.forEach((b) => {
      if (b.city) set.add(b.city);
    });
    return Array.from(set);
  }, [branches]);

  const activeBranch = useMemo(() => {
    if (!selectedBranchId || selectedBranchId === 'all') return null;
    return branches.find((b) => b.id === selectedBranchId) || null;
  }, [branches, selectedBranchId]);

  // Scoped roles (branch_owner AND branch_staff) get a locked badge — the
  // global outlet picker must never render for sessions limited to assigned
  // branches. Queries additionally clamp any persisted selection server-side
  // of trust (see resolveScopedBranchIds).
  if (!isGlobalRole) {
    return (
      <div className="flex min-w-0 items-center space-x-1.5 px-2.5 py-1.5 bg-surface border border-border rounded-xl text-xs text-white">
        <Store className="w-3.5 h-3.5 shrink-0 text-accent-light" />
        <span className="truncate font-semibold">{user?.branchIds?.[0] ? 'My Outlet' : 'Branch Scope'}</span>
      </div>
    );
  }

  // A failed outlet read used to render as the normal "All Outlets" button
  // with an empty city/outlet list inside. Say the list is unavailable and
  // make the button itself the retry, instead of pretending there are none.
  if (branchesError) {
    return (
      <div className="relative min-w-0">
        <button
          type="button"
          onClick={() => void refetchBranches()}
          disabled={branchesFetching}
          title={`${branchReadErrorMessage(branchesErrorValue)} — click to retry`}
          aria-label="Outlet list unavailable. Retry loading outlets."
          className="w-full flex min-h-11 min-w-0 max-w-[42vw] sm:max-w-none items-center space-x-2 px-3 py-1.5 bg-rose-950/40 hover:bg-rose-900/40 border border-rose-800/60 rounded-xl text-xs text-rose-200 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait overflow-hidden"
        >
          <Store className="w-3.5 h-3.5 shrink-0 text-rose-300" />
          <span className="font-semibold truncate min-w-0">
            {branchesFetching ? 'Retrying outlets…' : 'Outlets unavailable'}
          </span>
          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${branchesFetching ? 'animate-spin' : ''}`} />
        </button>
      </div>
    );
  }

  return (
    <div className="relative min-w-0" ref={dropdownRef}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={isOpen}
        aria-label="Select outlet"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex min-h-11 min-w-0 max-w-[42vw] sm:max-w-none items-center space-x-2 px-3 py-1.5 bg-surface hover:bg-[#1A351F] border border-border rounded-xl text-xs text-white transition-colors cursor-pointer overflow-hidden"
      >
        {activeBranch ? (
          <>
            <Store className="w-3.5 h-3.5 shrink-0 text-accent-light" />
            <span className="font-semibold truncate max-w-[150px] sm:max-w-[180px]" title={activeBranch.name}>
              {activeBranch.name.replace(/^Burgonomics\s+/i, '')}
            </span>
          </>
        ) : selectedCity !== 'all' ? (
          <>
            <MapPin className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            <span className="font-semibold truncate">City: {selectedCity}</span>
          </>
        ) : (
          <>
            <Globe className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            <span className="font-semibold truncate min-w-0">All Outlets</span>
          </>
        )}
        <ChevronDown className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
      </button>

      {isOpen && (
        <div
          role="menu"
          data-state="open"
          data-back-consumer="branch-switcher"
          aria-label="Select outlet"
          className="absolute left-0 top-full mt-2 w-72 max-w-[calc(100vw-2rem)] bg-surface border border-border rounded-2xl shadow-2xl z-50 overflow-hidden text-xs text-white"
        >
          <div className="p-2 border-b border-border">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                placeholder="Filter outlets or cities..."
                aria-label="Filter outlets or cities"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full min-h-11 pl-8 pr-3 py-1.5 bg-bg border border-border rounded-lg text-base sm:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto p-1.5 space-y-1 divide-y divide-[#1E3A24]">
            {/* All Outlets Option */}
            <button
              onClick={() => {
                setSelectedCity('all');
                setSelectedBranchId(null);
                setIsOpen(false);
              }}
              className={`w-full min-h-11 flex items-center justify-between px-3 py-2 rounded-lg hover:bg-surface-hover transition-colors text-left ${
                selectedCity === 'all' && !selectedBranchId ? 'bg-surface-hover text-accent-light font-bold' : 'text-zinc-200'
              }`}
            >
              <div className="flex items-center space-x-2">
                <Globe className="w-4 h-4 text-emerald-400" />
                <span>All Outlets (Total Brand)</span>
              </div>
              {selectedCity === 'all' && !selectedBranchId && <Check className="w-4 h-4" />}
            </button>

            {/* City Options */}
            <div className="pt-1">
              <div className="px-3 py-1 text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
                Filter by City
              </div>
              {cities.map((city) => (
                <button
                  key={city}
                  onClick={() => {
                    setSelectedCity(city);
                    setSelectedBranchId(null);
                    setIsOpen(false);
                  }}
                  className={`w-full min-h-11 flex items-center justify-between px-3 py-1.5 rounded-lg hover:bg-surface-hover transition-colors text-left ${
                    selectedCity === city && !selectedBranchId ? 'bg-surface-hover text-emerald-400 font-bold' : 'text-zinc-300'
                  }`}
                >
                  <div className="flex items-center space-x-2">
                    <MapPin className="w-3.5 h-3.5 text-zinc-400" />
                    <span>{city} (All Outlets)</span>
                  </div>
                  {selectedCity === city && !selectedBranchId && <Check className="w-4 h-4" />}
                </button>
              ))}
            </div>

            {/* Specific Branches */}
            <div className="pt-1">
              <div className="px-3 py-1 text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
                Specific Outlet
              </div>
              {branches
                .filter((b) => !search || b.name.toLowerCase().includes(search.toLowerCase()))
                .map((b) => (
                  <button
                    key={b.id}
                    onClick={() => {
                      setSelectedCity(b.city);
                      setSelectedBranchId(b.id);
                      setIsOpen(false);
                    }}
                    className={`w-full min-h-11 flex items-center justify-between px-3 py-1.5 rounded-lg hover:bg-surface-hover transition-colors text-left ${
                      selectedBranchId === b.id ? 'bg-surface-hover text-accent-light font-bold' : 'text-zinc-300'
                    }`}
                  >
                    <div className="flex items-center space-x-2">
                      <Store className="w-3.5 h-3.5 text-accent-light" />
                      <div className="truncate">
                        <div>{b.name}</div>
                        <div className="text-[10px] text-zinc-500">{b.city}</div>
                      </div>
                    </div>
                    {selectedBranchId === b.id && <Check className="w-4 h-4" />}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
