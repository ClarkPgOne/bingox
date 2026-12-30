// Keep the verified npm tarballs and their original consumers together.
// Later versions must run every earlier fixture, in addition to their own.
export const baselines = {
  '1.0.0': {
    integrity: {
      bingox:
        'DbJQfsBYsbwAiLUX3lM8Pkq96v6YX5RJ3tPjbHsR5A8kDRGLuuuXG+NuMqpCIoY/c8AZGFsLfXC8ouf9JtoOfA==',
      'create-bingox':
        'NnPGUPLONoHnT1olqdcjeXfa9VYY9c+GZhIikQcnAQdRVXM97UMYayT2AGE7FWrdZQ99P2+P7GKMn0KXrpUpFw==',
    },
    declarations: 'legacy-api.tsx',
    runtime: 'consumer.mjs',
    component: 'Orders',
  },
  '1.1.0': {
    integrity: {
      bingox:
        'mtw1Z30Jdn1Nu57/raok16KbzZ7xxM4673HvCJpZ9NZpmDdVuB8krz9/uN1jSTPtZLA9igIYc9XKERcsmybsAg==',
      'create-bingox':
        '12gEFGtUPbYM72YSwjYsSewBo8VYH+3vssDM8FKeSgn2kUL5Yadifvpy5mEBxS784D9evmfAUzv4d3ACO9xQmw==',
    },
    declarations: 'legacy-components.tsx',
    runtime: 'consumer-1.1.mjs',
    component: 'Invoice',
  },
  '1.2.0': {
    integrity: {
      bingox:
        'bC40w2uAMrCF+vOvpZTE+G0kWeLc+vCXmUVJhwQ4LRY7L+NB+bGHN+0wcjfaM1f+JgM3rGoxwtT2WR4aLkWGWA==',
      'create-bingox':
        'kaCGw1lLVe5YsfD+OP4zE/Jy4+fPnRuxxxTVSq73qZmXJex3v9co4CVF/XH1gMC4VBzgqKajONdezyz4x+cNOw==',
    },
    declarations: 'legacy-interactive.tsx',
    runtime: 'consumer-1.2.mjs',
    component: 'Quote',
  },
  '1.3.0': {
    integrity: {
      bingox:
        'Uo8MFYjuT7Kqt+Sg2OBnJEOyqlT5leQWCTh7UX53yygpgjoa49uaKy7/fV9KSmrq9tDPbrvq/kWFdEuT8xu7pg==',
      'create-bingox':
        '8x/AEBkjkif0MkZCcG0vPQ8SiL8edNppdvJ89kTmj93Vx0ghfOLkgHBykYtX4aajlROsTqssFv2TNBJI0r9dqA==',
    },
    declarations: 'editing.tsx',
    runtime: 'consumer-1.3.mjs',
    component: 'Editor',
  },
  '1.7.0': {
    integrity: {
      bingox:
        'cocDCGhQ3y2ZV76qZYC7YrGktwEpU9cFWIcYlxcGeYTRS+bKGy5Nei9prPhUmDXx1a1THsPEYMZFrDtHoQZiqQ==',
      'create-bingox':
        '9JpuqlitXaZJd6zpVxHVUfuL4PKEyPVOfdOOeGLcw1WBc4d21aF5+JuJBj7uoOPMuZL5o3KHQVyOrAaHqh8QeA==',
    },
    declarations: 'navigation.tsx',
    runtime: 'consumer-1.7.mjs',
    component: 'RouteCache',
    large: true,
  },
  '1.8.0': {
    integrity: {
      bingox:
        'rub6kqNh+U5jpExp9CbQLIdgaodvpv1T8p9xBkbii/POJB1HuPDtx4n2ddYTu+bdmCgo/jjPoEpR4SRDfUl5KA==',
      'create-bingox':
        'I3Jxi5E1QEjek0ZFgdLZ1EYqjBk1hnM+J0rHs92LHOZUU37ZePAkYAma70HOOy+0fa+5zDiq8T7S08d4kqv+dA==',
    },
    declarations: ['stream-boundaries.ts', 'router-recovery.ts'],
    runtime: 'consumer-1.8.mjs',
    component: 'Recovery',
    large: true,
  },
  '1.8.1': {
    integrity: {
      bingox:
        'f3LJrr12Scw03HBrrA+SPlmE4XzJ6mc7NK+laZfXRBpUAWtv9AUCTkTOlsJK/6h4ni9QKQpymNxICB0O2RzcOg==',
      'create-bingox':
        'nqrPE+v2UDgJaUHSbj3S6XcRq/to5jSo/mVQ3f9fTFQrNnu7PQ0uKcLcib5+WoAn7G4KA9ggtY+lba2nqjCKjw==',
    },
    declarations: 'draft-discard.ts',
    runtime: 'consumer-1.8.1.mjs',
    component: 'DraftDiscard',
    large: true,
  },
  '1.9.0': {
    integrity: {
      bingox:
        'R1yGcxVfjtOfuCbfG9Tn3Prt6qqZFe23PU2tUx+w/5pcm/kUl04Nj9U2May8UBRGm8z4ABirGyRlqzy+zXqk4A==',
      'create-bingox':
        'Fdx1oUV8MzPlqBr8C7Fen1prZbZkjdAq71Z9ny/HH4dxhhBYO0/+7/fBDd9RUs5o7d5V7s8DM40uwopAr3bGKQ==',
    },
    declarations: 'component-owner.tsx',
    runtime: 'consumer-1.9.mjs',
    component: 'OrderNote',
    archives: true,
    large: true,
  },
}

export function consumersThrough(version) {
  const versions = Object.keys(baselines)
  const end = versions.indexOf(version)
  if (end < 0) throw new Error('Unknown compatibility baseline: ' + version)
  return versions.slice(0, end + 1).map((v) => baselines[v])
}
