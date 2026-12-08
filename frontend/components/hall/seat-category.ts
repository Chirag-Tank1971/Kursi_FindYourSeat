export function categoryLabel(category: string): string {
  return ({ classic: 'Front / Stalls', prime: 'Standard', premium: 'Premium', recliner: 'Recliner', wheelchair: 'Wheelchair space', companion: 'Companion' } as Record<string, string>)[category] ?? category;
}

export function categoryColor(category: string): string {
  return ({ classic: '#e94d56', prime: '#70c75b', premium: '#368fea', recliner: '#b35adb', wheelchair: '#72bdd0', companion: '#d5bd75' } as Record<string, string>)[category] ?? '#aaa';
}
