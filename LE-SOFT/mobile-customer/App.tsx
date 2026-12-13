import './global.css';
import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ActivityIndicator, View } from 'react-native';
import type { Session } from '@supabase/supabase-js';
import { Store, ShoppingCart, ListOrdered, User } from 'lucide-react-native';

import { supabase } from './src/lib/supabase';
import AuthScreen from './src/screens/AuthScreen';
import StorefrontScreen from './src/screens/StorefrontScreen';

const Tab = createBottomTabNavigator();

export default function App() {
  const [session, setSession] = React.useState<Session | null>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      if (!active) return;
      setSession(initialSession);
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (active) {
        setSession(nextSession);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return (
      <SafeAreaProvider>
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'white' }}>
          <ActivityIndicator size="large" color="#2563eb" />
        </View>
      </SafeAreaProvider>
    );
  }

  if (!session) {
    return (
      <SafeAreaProvider>
        <AuthScreen onAuth={(nextSession) => setSession(nextSession)} />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <NavigationContainer>
        <Tab.Navigator
          screenOptions={{
            headerShown: false,
            tabBarStyle: {
              backgroundColor: '#ffffff',
              borderTopColor: '#e5e7eb',
              paddingBottom: 5,
              paddingTop: 5,
              height: 60,
            },
            tabBarActiveTintColor: '#2563eb',
            tabBarInactiveTintColor: '#9ca3af',
          }}
        >
          <Tab.Screen
            name="Shop"
            component={StorefrontScreen}
            options={{ tabBarIcon: ({ color, size }) => <Store color={color} size={size} /> }}
          />
          <Tab.Screen
            name="Cart"
            component={StorefrontScreen}
            options={{ tabBarIcon: ({ color, size }) => <ShoppingCart color={color} size={size} /> }}
          />
          <Tab.Screen
            name="Orders"
            component={StorefrontScreen}
            options={{ tabBarIcon: ({ color, size }) => <ListOrdered color={color} size={size} /> }}
          />
          <Tab.Screen
            name="Profile"
            component={StorefrontScreen}
            options={{ tabBarIcon: ({ color, size }) => <User color={color} size={size} /> }}
          />
        </Tab.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
