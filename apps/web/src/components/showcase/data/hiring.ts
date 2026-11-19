/** Showcase hiring data: one opening (Project Manager, Projects & Execution). Invented people. */
export type Stage = 'applied' | 'screening' | 'interview' | 'offer' | 'hired';

export interface Candidate {
  id: string;
  name: string;
  currentTitle: string;
  currentCompany: string;
  experienceYears: number;
  match: number; // 0–100
  location: string;
  source: 'Referral' | 'Careers site' | 'LinkedIn' | 'Agency';
  lastActivity: string; // pre-formatted relative time
  noticeDays: number;
  stage: Stage;
  /** Current CTC in paise. */
  currentCtc: bigint;
  skills: string[];
}

const L = (lakh: number) => BigInt(Math.round(lakh * 100_000)) * 100n;

export const candidates: Candidate[] = [
  { id: 'c01', name: 'Ananya Kulkarni', currentTitle: 'Senior Project Engineer', currentCompany: 'Brightfield Renewables', experienceYears: 9, match: 92, location: 'Pune', source: 'Referral', lastActivity: '2 h ago', noticeDays: 60, stage: 'interview', currentCtc: L(21.5), skills: ['Utility-scale PV', 'Primavera P6', 'Stakeholder management'] },
  { id: 'c02', name: 'Rahul Venkatesh', currentTitle: 'Project Manager', currentCompany: 'Ardent Infra', experienceYears: 11, match: 88, location: 'Hyderabad', source: 'LinkedIn', lastActivity: 'Yesterday', noticeDays: 90, stage: 'offer', currentCtc: L(26), skills: ['EPC delivery', 'Contract management', 'Budget control'] },
  { id: 'c03', name: 'Sneha Patwardhan', currentTitle: 'Construction Manager', currentCompany: 'Tarang Power', experienceYears: 8, match: 81, location: 'Nagpur', source: 'Careers site', lastActivity: '3 h ago', noticeDays: 30, stage: 'interview', currentCtc: L(18), skills: ['Rooftop solar', 'Safety leadership', 'Site planning'] },
  { id: 'c04', name: 'Mohit Agarwal', currentTitle: 'Project Engineer', currentCompany: 'Solvane Energy', experienceYears: 6, match: 74, location: 'Jaipur', source: 'Agency', lastActivity: '1 d ago', noticeDays: 30, stage: 'screening', currentCtc: L(12.5), skills: ['Module installation', 'Vendor coordination'] },
  { id: 'c05', name: 'Fatima Hussain', currentTitle: 'Planning Manager', currentCompany: 'Kiran EPC', experienceYears: 10, match: 86, location: 'Pune', source: 'Referral', lastActivity: '20 min ago', noticeDays: 60, stage: 'screening', currentCtc: L(22), skills: ['Scheduling', 'Earned value', 'Risk registers'] },
  { id: 'c06', name: 'Nikhil Shetty', currentTitle: 'Site Lead', currentCompany: 'Helion Builders', experienceYears: 7, match: 69, location: 'Mangaluru', source: 'Careers site', lastActivity: '2 d ago', noticeDays: 45, stage: 'applied', currentCtc: L(14), skills: ['Civil works', 'Labour planning'] },
  { id: 'c07', name: 'Ritika Sood', currentTitle: 'Project Manager', currentCompany: 'Northstar Solar', experienceYears: 12, match: 90, location: 'Gurugram', source: 'LinkedIn', lastActivity: '5 h ago', noticeDays: 90, stage: 'applied', currentCtc: L(28), skills: ['Hybrid plants', 'Client handling', 'Commissioning'] },
  { id: 'c08', name: 'Aditya Rane', currentTitle: 'Electrical Engineer', currentCompany: 'Voltline', experienceYears: 5, match: 63, location: 'Mumbai', source: 'Careers site', lastActivity: '3 d ago', noticeDays: 30, stage: 'applied', currentCtc: L(10), skills: ['HT/LT systems', 'AutoCAD'] },
  { id: 'c09', name: 'Deepa Natarajan', currentTitle: 'Senior Project Manager', currentCompany: 'Suryodaya Projects', experienceYears: 14, match: 84, location: 'Chennai', source: 'Agency', lastActivity: '6 h ago', noticeDays: 90, stage: 'interview', currentCtc: L(31), skills: ['Portfolio delivery', 'Team building'] },
  { id: 'c10', name: 'Karan Thakur', currentTitle: 'Project Coordinator', currentCompany: 'Greenline EPC', experienceYears: 4, match: 58, location: 'Indore', source: 'Careers site', lastActivity: '4 d ago', noticeDays: 15, stage: 'applied', currentCtc: L(7.5), skills: ['Documentation', 'MIS'] },
  { id: 'c11', name: 'Shreya Ghosh', currentTitle: 'Project Manager', currentCompany: 'Lumen Infra', experienceYears: 9, match: 79, location: 'Kolkata', source: 'Referral', lastActivity: 'Yesterday', noticeDays: 60, stage: 'screening', currentCtc: L(20), skills: ['Substations', 'Commissioning'] },
  { id: 'c12', name: 'Vivek Iyengar', currentTitle: 'Project Manager', currentCompany: 'Meridian Power', experienceYears: 10, match: 85, location: 'Bengaluru', source: 'LinkedIn', lastActivity: '1 w ago', noticeDays: 60, stage: 'hired', currentCtc: L(24), skills: ['Floating solar', 'Cost control'] },
];

export const stages: readonly { id: Stage; tint: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 }[] = [
  { id: 'applied', tint: 2 },
  { id: 'screening', tint: 3 },
  { id: 'interview', tint: 7 },
  { id: 'offer', tint: 5 },
  { id: 'hired', tint: 4 },
];
