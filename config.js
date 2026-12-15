// Supabase project for the raffle. The publishable key is meant for browsers:
// it only allows what the database's row-level security and functions allow.
// Never put the secret / service-role key here.
window.RAFFLE_CONFIG = {
  supabaseUrl: 'https://nzzsztakkwmolehwtaom.supabase.co',
  supabaseKey: 'sb_publishable_4LIls5v_AvsL4CmCeFGqOA_77fS6y3k',
  // Device sign-in takes a username: "rhic" signs in as rhic@<loginDomain>. Create that user in
  // Supabase (Authentication > Users > Add user, Auto confirm). A full email also still works.
  loginDomain: 'raffle.local',
};
