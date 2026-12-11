'use client';

import { useCallback, useEffect, useReducer } from 'react';

import { searchObjectsAction } from '@/app/actions/objects';

export interface ObjectSearchOption {
  id: string;
  label: string;
}

export type ObjectSearchStatus = 'idle' | 'loading' | 'success' | 'error';

type SearchableObjectType = 'company' | 'project';

interface ObjectSearchState {
  query: string;
  options: ObjectSearchOption[];
  requestId: number;
  status: ObjectSearchStatus;
}

type ObjectSearchAction =
  | { type: 'queryChanged'; query: string }
  | { type: 'retry' }
  | { type: 'requestSucceeded'; requestId: number; options: ObjectSearchOption[] }
  | { type: 'requestFailed'; requestId: number };

const initialState: ObjectSearchState = {
  query: '',
  options: [],
  requestId: 0,
  status: 'idle',
};

function objectSearchReducer(
  state: ObjectSearchState,
  action: ObjectSearchAction,
): ObjectSearchState {
  switch (action.type) {
    case 'queryChanged':
      return beginSearch(state, action.query);
    case 'retry':
      return beginSearch(state, state.query);
    case 'requestSucceeded':
      return action.requestId === state.requestId
        ? { ...state, options: action.options, status: 'success' }
        : state;
    case 'requestFailed':
      return action.requestId === state.requestId
        ? { ...state, options: [], status: 'error' }
        : state;
  }
}

function beginSearch(state: ObjectSearchState, query: string): ObjectSearchState {
  return {
    query,
    options: [],
    requestId: state.requestId + 1,
    status: query.trim().length < 2 ? 'idle' : 'loading',
  };
}

/** Debounced workspace search for one object type; responses to superseded queries are ignored. */
export function useObjectSearch(type: SearchableObjectType): {
  query: string;
  setQuery: (query: string) => void;
  options: ObjectSearchOption[];
  status: ObjectSearchStatus;
  retry: () => void;
} {
  const [state, dispatch] = useReducer(objectSearchReducer, initialState);

  const setQuery = useCallback((query: string) => {
    dispatch({ type: 'queryChanged', query });
  }, []);

  const retry = useCallback(() => {
    dispatch({ type: 'retry' });
  }, []);

  useEffect(() => {
    if (state.status !== 'loading') return;

    const normalized = state.query.trim();
    const requestId = state.requestId;
    let active = true;
    const timer = setTimeout(() => {
      void searchObjectsAction({ query: normalized, type })
        .then((result) => {
          if (!active) return;
          dispatch({
            type: 'requestSucceeded',
            requestId,
            options: result.results.flatMap((row) =>
              row.type === type ? [{ id: row.id, label: row.canonicalName }] : [],
            ),
          });
        })
        .catch(() => {
          if (!active) return;
          dispatch({ type: 'requestFailed', requestId });
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [state.query, state.requestId, state.status, type]);

  return {
    query: state.query,
    setQuery,
    options: state.options,
    status: state.status,
    retry,
  };
}
